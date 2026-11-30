"""
Roof assessment engine for Glomax.

This file does the real roof assessment. It does NOT use fixed packages.
It takes what the Partner Installer measures on site and works out the
result step by step:

  1. Roof area      - from the roof outline points drawn on the map
  2. Usable area    - roof area minus space for walkways, vents and edges
  3. Panels that fit
  4. Sunlight hours - for the exact location (NASA POWER solar data)
  5. Energy per kW  - sunlight x system losses x roof direction x
                      shading x roof tilt
  6. Size needed    - from the customer's monthly electric bill
  7. Package        - the best package size that fits the roof
  8. Yearly energy, monthly savings and payback years
  9. Suitability score (0 to 100) and rating

Custom (auto compute): when the customer wants more (or less) than the
installer's estimate, the Partner Installer can add a custom size and extra
items. compute_custom() works out the panels, roof space, price, savings and
payback for that request, using the same site numbers.

Every step is saved in a list ("steps") so the Partner Installer, Staff,
and the panel can see exactly how the result was made.

The numbers below are common rules of thumb for solar in the Philippines.
Change them here if the company uses other values.
"""
import logging
import math

import requests
from django.conf import settings
from django.core.cache import cache

logger = logging.getLogger(__name__)


class RoofEngineError(ValueError):
    """Raised when the site data is not good enough to make a result."""


class CustomEstimateError(RoofEngineError):
    """Raised when the custom request (size or extra items) is not valid."""


# ---------- Settings (rules of thumb) ----------

EARTH_RADIUS_M = 6371008.8

PANEL_WATT = 550            # one solar panel, in watts
PANEL_AREA_SQM = 2.6        # size of one panel
SPACING_FACTOR = 1.10       # extra space between panels (10%)
PERFORMANCE_RATIO = 0.78    # system losses: heat, wiring, inverter, dust
DEFAULT_SUN_HOURS = 4.5     # used only if the solar data can't be reached
BASE_USABLE_RATIO = 0.75    # share of the roof that can hold panels
DAYS_PER_MONTH = 30.4
BEST_TILT_DEGREES = 12      # good tilt for the Philippines

# Pesos per kWh. Can be changed with ROOF_ELECTRICITY_RATE in settings.
DEFAULT_ELECTRICITY_RATE = 12.0

# The package sizes the company sells
PACKAGE_SIZES = (3, 6, 8, 10)

# Same package prices as the New Request page
PACKAGE_PRICES = {
    ('ON_GRID', 3): 106000,
    ('ON_GRID', 6): 155000,
    ('ON_GRID', 8): 205000,
    ('ON_GRID', 10): 245000,
    ('HYBRID', 3): 215000,
    ('HYBRID', 6): 260000,
    ('HYBRID', 8): 335000,
    ('HYBRID', 10): 375000,
}

# A roof in poor condition has less space that is safe for panels
CONDITION_USABLE = {'GOOD': 1.0, 'FAIR': 0.9, 'POOR': 0.7}

# Which way the roof faces. South is best in the Philippines.
DIRECTION_FACTORS = {
    'S': 1.00, 'SE': 0.96, 'SW': 0.96,
    'E': 0.90, 'W': 0.90,
    'NE': 0.82, 'NW': 0.82,
    'N': 0.74,
    'FLAT': 0.93,
}
DIRECTION_LABELS = {
    'S': 'South', 'SE': 'South-East', 'SW': 'South-West',
    'E': 'East', 'W': 'West',
    'NE': 'North-East', 'NW': 'North-West',
    'N': 'North', 'FLAT': 'Flat roof',
}

# How much shade falls on the roof
SHADING_FACTORS = {'NONE': 1.0, 'LIGHT': 0.92, 'MODERATE': 0.80, 'HEAVY': 0.65}
SHADING_LABELS = {
    'NONE': 'No shade', 'LIGHT': 'Light shade',
    'MODERATE': 'Moderate shade', 'HEAVY': 'Heavy shade',
}

NASA_POWER_URL = 'https://power.larc.nasa.gov/api/temporal/climatology/point'

# The Philippines, with a little extra room. Used to reject fake pins.
PH_LAT_RANGE = (4.0, 22.0)
PH_LNG_RANGE = (116.0, 127.5)


# ---------- Small helpers ----------

def haversine_m(lat1, lng1, lat2, lng2):
    """Distance in meters between two points on the map."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    d_lat = p2 - p1
    d_lng = math.radians(lng2 - lng1)
    a = math.sin(d_lat / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(d_lng / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(a))


def clean_outline(points):
    """Checks the roof outline and returns it as a list of (lat, lng)."""
    if not isinstance(points, (list, tuple)) or len(points) < 3:
        raise RoofEngineError('Draw the roof outline with at least 3 corners.')
    if len(points) > 40:
        raise RoofEngineError('The roof outline has too many corners (40 at most).')

    cleaned = []
    for point in points:
        try:
            lat, lng = float(point[0]), float(point[1])
        except (TypeError, ValueError, IndexError, KeyError):
            raise RoofEngineError('The roof outline has a corner that is not valid.')
        if not (PH_LAT_RANGE[0] <= lat <= PH_LAT_RANGE[1] and PH_LNG_RANGE[0] <= lng <= PH_LNG_RANGE[1]):
            raise RoofEngineError('The roof outline is outside the Philippines.')
        cleaned.append((lat, lng))
    return cleaned


def polygon_area_sqm(points):
    """Flat area (plan view) of the outline, in square meters."""
    lat0 = sum(p[0] for p in points) / len(points)
    kx = math.radians(1) * EARTH_RADIUS_M * math.cos(math.radians(lat0))
    ky = math.radians(1) * EARTH_RADIUS_M
    xy = [(lng * kx, lat * ky) for lat, lng in points]

    total = 0.0
    for i in range(len(xy)):
        x1, y1 = xy[i]
        x2, y2 = xy[(i + 1) % len(xy)]
        total += x1 * y2 - x2 * y1
    return abs(total) / 2


def get_sun_hours(lat, lng):
    """
    Peak sun hours per day for this place (kWh per square meter per day),
    from NASA POWER. Returns (hours, source). The answer is kept for 30
    days for places close to each other, so it is not asked again and
    again. If NASA can't be reached, a normal Philippine value is used and
    the source says so.
    """
    key = f"nasa_sun_hours_{round(lat, 1)}_{round(lng, 1)}"
    cached = cache.get(key)
    if cached:
        return cached, 'NASA POWER'

    try:
        response = requests.get(
            NASA_POWER_URL,
            params={
                'parameters': 'ALLSKY_SFC_SW_DWN',
                'community': 'RE',
                'longitude': round(lng, 3),
                'latitude': round(lat, 3),
                'format': 'JSON',
            },
            timeout=6,
        )
        response.raise_for_status()
        value = float(response.json()['properties']['parameter']['ALLSKY_SFC_SW_DWN']['ANN'])
        if value > 0:
            value = round(value, 2)
            cache.set(key, value, 60 * 60 * 24 * 30)
            return value, 'NASA POWER'
    except Exception:
        logger.warning('Could not get sun hours from NASA POWER, using the default value.', exc_info=True)

    return DEFAULT_SUN_HOURS, 'Default value (solar data service not reachable)'


def panels_for(kw):
    return math.ceil(kw * 1000 / PANEL_WATT)


def tilt_factor(tilt):
    """Best near BEST_TILT_DEGREES. Steeper or flatter roofs lose a little."""
    return max(0.85, 1 - 0.003 * abs(tilt - BEST_TILT_DEGREES))


def round2(value):
    return None if value is None else round(float(value), 2)


# ---------- Custom request (auto compute) ----------

CUSTOM_MAX_KW = 100
CUSTOM_MAX_PANELS = 300
CUSTOM_MAX_EXTRAS = 20
CUSTOM_MAX_PRICE = 50_000_000


def price_for_kw(system, kw):
    """
    Price for any size. A size in the package table uses that price. Other
    sizes are estimated from the package prices: between two packages the
    price is worked out in a straight line, below the smallest package it is
    in proportion, and above the biggest it keeps the same price per kW as
    the last two packages. The Partner Installer can type another price.
    Returns (price, source).
    """
    points = sorted((size, PACKAGE_PRICES[(system, size)]) for size in PACKAGE_SIZES)
    for size, price in points:
        if abs(kw - size) < 1e-9:
            return float(price), 'Package price list'
    if kw < points[0][0]:
        return round(points[0][1] / points[0][0] * kw), 'Estimated from the smallest package'
    if kw > points[-1][0]:
        (s1, p1), (s2, p2) = points[-2], points[-1]
        return round(p2 + (p2 - p1) / (s2 - s1) * (kw - s2)), 'Estimated from the biggest packages'
    for (s1, p1), (s2, p2) in zip(points, points[1:]):
        if s1 < kw < s2:
            return round(p1 + (p2 - p1) / (s2 - s1) * (kw - s1)), 'Estimated between two packages'
    return None, ''


def _number(value, label, minimum, maximum):
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise CustomEstimateError(f'{label} is not a valid number.')
    if number != number or number < minimum or number > maximum:
        raise CustomEstimateError(f'{label} must be from {minimum:g} to {maximum:,.0f}.')
    return number


def compute_custom(custom, system, yield_per_kw_day, monthly_kwh, max_panels, usable_area, rate):
    """
    Works out a custom request from the same site numbers as the main
    result. 'custom' is what the Partner Installer typed:
      { mode: 'kw' | 'panels', kw, panels, price (optional),
        extras: [{ name, qty, unit_price }], note }
    Returns a dictionary that is safe to save as JSON.
    """
    if not isinstance(custom, dict):
        raise CustomEstimateError('The custom request is not valid.')

    mode = custom.get('mode')
    if mode == 'panels':
        panels = int(_number(custom.get('panels'), 'Number of panels', 1, CUSTOM_MAX_PANELS))
        kw = panels * PANEL_WATT / 1000
    elif mode == 'kw':
        kw = _number(custom.get('kw'), 'System size (kW)', 0.5, CUSTOM_MAX_KW)
        panels = panels_for(kw)
    else:
        raise CustomEstimateError('Choose how the custom size is entered: by kW or by number of panels.')

    steps = []
    warnings = []

    steps.append({
        'key': 'custom_size',
        'label': 'Custom system size',
        'value': f'{kw:g} kW ({panels} panels)',
        'note': (
            f'The customer asked for {panels} panels.' if mode == 'panels'
            else f'{kw:g} kW needs {panels} panels of {PANEL_WATT} W.'
        ),
    })

    # Does it fit the roof?
    area_needed = panels * PANEL_AREA_SQM * SPACING_FACTOR
    fits = panels <= max_panels
    steps.append({
        'key': 'custom_space',
        'label': 'Roof space needed',
        'value': f'{area_needed:.1f} sq.m',
        'note': (
            f'The roof can hold {max_panels} panels, so this fits.' if fits
            else f'The roof can hold only {max_panels} panels ({usable_area:.1f} sq.m usable).'
        ),
    })
    if not fits:
        warnings.append(
            f'This size needs {panels} panels but the roof holds only {max_panels}. '
            'Check with the customer, or use a smaller size.'
        )

    # Price
    override = custom.get('price')
    overridden = override not in (None, '')
    if overridden:
        base_price = _number(override, 'Price for the system', 0, CUSTOM_MAX_PRICE)
        price_source = 'Entered by the Partner Installer'
    else:
        base_price, price_source = price_for_kw(system, kw)
    steps.append({
        'key': 'custom_price',
        'label': 'System price',
        'value': f'{base_price:,.0f} pesos',
        'note': f'{price_source}.',
    })

    # Extra items
    raw_extras = custom.get('extras') or []
    if not isinstance(raw_extras, list):
        raise CustomEstimateError('The extra items are not valid.')
    if len(raw_extras) > CUSTOM_MAX_EXTRAS:
        raise CustomEstimateError(f'You can add up to {CUSTOM_MAX_EXTRAS} extra items.')
    extras = []
    for index, item in enumerate(raw_extras, start=1):
        if not isinstance(item, dict):
            raise CustomEstimateError(f'Extra item {index} is not valid.')
        name = str(item.get('name') or '').strip()
        if not name:
            raise CustomEstimateError(f'Enter a name for extra item {index}.')
        if len(name) > 60:
            raise CustomEstimateError(f'The name of extra item {index} is too long (60 letters at most).')
        qty = int(_number(item.get('qty'), f'Quantity of extra item {index}', 1, 1000))
        unit_price = _number(item.get('unit_price'), f'Price of extra item {index}', 0, 10_000_000)
        extras.append({
            'name': name,
            'qty': qty,
            'unit_price': round2(unit_price),
            'line_total': round2(qty * unit_price),
        })
    extras_total = sum(e['line_total'] for e in extras)
    if extras:
        steps.append({
            'key': 'custom_extras',
            'label': 'Extra items',
            'value': f'{extras_total:,.0f} pesos',
            'note': ', '.join(f"{e['qty']} x {e['name']}" for e in extras) + '.',
        })

    total_price = base_price + extras_total
    steps.append({
        'key': 'custom_total',
        'label': 'Total price',
        'value': f'{total_price:,.0f} pesos',
        'note': 'System price plus extra items.' if extras else 'System price only.',
    })

    # Energy, savings, payback
    annual_kwh = kw * yield_per_kw_day * 365
    made_per_month = kw * yield_per_kw_day * DAYS_PER_MONTH
    steps.append({
        'key': 'custom_annual',
        'label': 'Energy made per year',
        'value': f'{annual_kwh:,.0f} kWh',
        'note': f'{kw:g} kW x {yield_per_kw_day:.2f} kWh x 365 days.',
    })

    monthly_savings = payback_years = coverage = None
    if monthly_kwh:
        coverage = made_per_month / monthly_kwh * 100
        used_from_solar = min(made_per_month, monthly_kwh)
        monthly_savings = used_from_solar * rate
        steps.append({
            'key': 'custom_savings',
            'label': 'Estimated savings per month',
            'value': f'{monthly_savings:,.0f} pesos',
            'note': f'The system covers about {min(coverage, 100):.0f}% of the customer\'s use.',
        })
        if made_per_month > monthly_kwh * 1.05:
            warnings.append(
                'This size makes more energy than the customer uses each month. '
                'The extra energy is not counted in the savings.'
            )
        if total_price and monthly_savings > 0:
            payback_years = total_price / (monthly_savings * 12)
            steps.append({
                'key': 'custom_payback',
                'label': 'Payback time',
                'value': f'{payback_years:.1f} years',
                'note': f'Total price {total_price:,.0f} pesos divided by yearly savings.',
            })
    else:
        steps.append({
            'key': 'custom_savings',
            'label': 'Estimated savings per month',
            'value': 'Not computed',
            'note': 'No monthly electric bill was given.',
        })

    return {
        'mode': mode,
        'kw': round2(kw),
        'panels': panels,
        'fits_roof': fits,
        'max_panels': max_panels,
        'area_needed_sqm': round2(area_needed),
        'base_price': round2(base_price),
        'price_source': price_source,
        'price_overridden': overridden,
        'extras': extras,
        'extras_total': round2(extras_total),
        'total_price': round2(total_price),
        'annual_kwh': round2(annual_kwh),
        'monthly_savings': round2(monthly_savings),
        'payback_years': round2(payback_years),
        'coverage_percent': round2(coverage),
        'warnings': warnings,
        'note': str(custom.get('note') or '').strip()[:300],
        'steps': steps,
    }


# ---------- The assessment ----------

def assess_roof(outline, tilt_degrees, direction, shading, roof_condition,
                monthly_bill=None, system_type='ON_GRID', custom=None):
    """
    Makes the full roof assessment. Returns a dictionary that is safe to
    save as JSON. Raises RoofEngineError if the site data is not valid.
    If 'custom' is given (the customer's own size and extra items), the
    result also has a "custom" part worked out from the same site numbers.
    """
    points = clean_outline(outline)

    try:
        tilt = float(tilt_degrees)
    except (TypeError, ValueError):
        raise RoofEngineError('Enter the roof tilt in degrees.')
    if not 0 <= tilt <= 60:
        raise RoofEngineError('The roof tilt must be from 0 to 60 degrees.')

    if direction not in DIRECTION_FACTORS:
        raise RoofEngineError('Pick the direction the roof faces.')
    if shading not in SHADING_FACTORS:
        raise RoofEngineError('Pick how much shade the roof gets.')
    condition = roof_condition if roof_condition in CONDITION_USABLE else 'GOOD'
    system = system_type if system_type in ('ON_GRID', 'HYBRID') else 'ON_GRID'

    bill = None
    if monthly_bill not in (None, ''):
        try:
            bill = float(monthly_bill)
        except (TypeError, ValueError):
            raise RoofEngineError('The monthly electric bill is not a valid number.')
        if bill < 0:
            raise RoofEngineError('The monthly electric bill can not be negative.')
        if bill == 0:
            bill = None

    rate = float(getattr(settings, 'ROOF_ELECTRICITY_RATE', DEFAULT_ELECTRICITY_RATE))
    steps = []

    # 1. Roof area. The outline is a view from above, so a sloped roof
    # is bigger than its outline.
    plan_area = polygon_area_sqm(points)
    if plan_area < 10:
        raise RoofEngineError('The roof outline is too small. Draw the whole roof.')
    if plan_area > 5000:
        raise RoofEngineError('The roof outline is too large. Please draw the roof again.')
    roof_area = plan_area / math.cos(math.radians(tilt))
    steps.append({
        'key': 'roof_area',
        'label': 'Roof area',
        'value': f'{roof_area:.1f} sq.m',
        'note': f'Outline area {plan_area:.1f} sq.m, corrected for the {tilt:.0f} degree slope.',
    })

    # 2. Usable area
    usable_ratio = BASE_USABLE_RATIO * CONDITION_USABLE[condition]
    usable_area = roof_area * usable_ratio
    steps.append({
        'key': 'usable_area',
        'label': 'Usable area for panels',
        'value': f'{usable_area:.1f} sq.m',
        'note': f'{usable_ratio * 100:.0f}% of the roof is kept for panels. The rest is for walkways, vents and edges.',
    })

    # 3. Panels that fit
    max_panels = int(usable_area // (PANEL_AREA_SQM * SPACING_FACTOR))
    capacity_kw = max_panels * PANEL_WATT / 1000
    steps.append({
        'key': 'max_panels',
        'label': 'Panels that fit',
        'value': f'{max_panels} panels ({capacity_kw:.2f} kW)',
        'note': f'One {PANEL_WATT} W panel needs about {PANEL_AREA_SQM * SPACING_FACTOR:.1f} sq.m with spacing.',
    })

    # 4. Sunlight
    center_lat = sum(p[0] for p in points) / len(points)
    center_lng = sum(p[1] for p in points) / len(points)
    sun_hours, sun_source = get_sun_hours(center_lat, center_lng)
    steps.append({
        'key': 'sun_hours',
        'label': 'Sunlight at this location',
        'value': f'{sun_hours} hours per day',
        'note': f'Source: {sun_source}.',
    })

    # 5. Energy from each installed kW per day
    f_direction = DIRECTION_FACTORS[direction]
    f_shading = SHADING_FACTORS[shading]
    f_tilt = tilt_factor(tilt)
    yield_per_kw_day = sun_hours * PERFORMANCE_RATIO * f_direction * f_shading * f_tilt
    steps.append({
        'key': 'yield',
        'label': 'Energy from each 1 kW per day',
        'value': f'{yield_per_kw_day:.2f} kWh',
        'note': (
            f'{sun_hours} sun hours x {PERFORMANCE_RATIO} system efficiency x '
            f'{f_direction} ({DIRECTION_LABELS[direction]}) x {f_shading} ({SHADING_LABELS[shading]}) x '
            f'{f_tilt:.2f} (tilt).'
        ),
    })

    # 6. Size needed from the electric bill
    monthly_kwh = needed_kw = None
    if bill:
        monthly_kwh = bill / rate
        needed_kw = (monthly_kwh / DAYS_PER_MONTH) / yield_per_kw_day
        steps.append({
            'key': 'needed',
            'label': 'System size the customer needs',
            'value': f'{needed_kw:.2f} kW',
            'note': f'Bill of {bill:,.0f} pesos at {rate:.0f} pesos per kWh is about {monthly_kwh:.0f} kWh a month.',
        })
    else:
        steps.append({
            'key': 'needed',
            'label': 'System size the customer needs',
            'value': 'Not computed',
            'note': 'No monthly electric bill was given, so the biggest package that fits the roof is suggested.',
        })

    # 7. Package that fits
    fitting = [s for s in PACKAGE_SIZES if panels_for(s) <= max_panels]
    package_kw = None
    if fitting:
        target = min(needed_kw, capacity_kw) if needed_kw else capacity_kw
        bigger = [s for s in fitting if s >= target]
        package_kw = min(bigger) if bigger else max(fitting)
        steps.append({
            'key': 'package',
            'label': 'Recommended package',
            'value': f'{package_kw}KW',
            'note': 'Smallest package that covers the need and still fits the roof.' if bigger
                    else 'The roof is smaller than the need, so the biggest package that fits is suggested.',
        })
    else:
        steps.append({
            'key': 'package',
            'label': 'Recommended package',
            'value': 'No package fits',
            'note': f'The roof holds only {max_panels} panels. The smallest package (3KW) needs {panels_for(3)}.',
        })

    # 8. Energy, savings, payback
    annual_kwh = monthly_savings = payback_years = price = None
    if package_kw:
        annual_kwh = package_kw * yield_per_kw_day * 365
        steps.append({
            'key': 'annual',
            'label': 'Energy made per year',
            'value': f'{annual_kwh:,.0f} kWh',
            'note': f'{package_kw} kW x {yield_per_kw_day:.2f} kWh x 365 days.',
        })
        price = PACKAGE_PRICES.get((system, package_kw))
        if monthly_kwh:
            made_per_month = package_kw * yield_per_kw_day * DAYS_PER_MONTH
            used_from_solar = min(made_per_month, monthly_kwh)
            monthly_savings = used_from_solar * rate
            steps.append({
                'key': 'savings',
                'label': 'Estimated savings per month',
                'value': f'{monthly_savings:,.0f} pesos',
                'note': f'{used_from_solar:.0f} kWh of the customer\'s use is covered by solar.',
            })
            if price and monthly_savings > 0:
                payback_years = price / (monthly_savings * 12)
                steps.append({
                    'key': 'payback',
                    'label': 'Payback time',
                    'value': f'{payback_years:.1f} years',
                    'note': f'Package price {price:,.0f} pesos divided by yearly savings.',
                })

    # 9. Suitability score
    if needed_kw:
        area_score = 35 * min(1.0, capacity_kw / needed_kw)
    else:
        area_score = 35 * min(1.0, capacity_kw / PACKAGE_SIZES[0])
    direction_score = 20 * (f_direction - 0.74) / (1.0 - 0.74)
    shading_score = 20 * (f_shading - 0.65) / (1.0 - 0.65)
    condition_score = {'GOOD': 15, 'FAIR': 10, 'POOR': 3}[condition]
    tilt_score = 10 * (f_tilt - 0.85) / (1.0 - 0.85)
    score = round(max(0, min(100, area_score + direction_score + shading_score + condition_score + tilt_score)))

    if package_kw is None:
        score = min(score, 40)
    if score >= 75:
        rating, rating_text = 'HIGH', 'Highly suitable'
    elif score >= 50:
        rating, rating_text = 'MODERATE', 'Suitable with limits'
    else:
        rating, rating_text = 'LOW', 'Low suitability'

    steps.append({
        'key': 'score',
        'label': 'Suitability score',
        'value': f'{score} / 100 ({rating_text})',
        'note': (
            f'Roof space {area_score:.0f}/35, direction {direction_score:.0f}/20, '
            f'shade {shading_score:.0f}/20, roof condition {condition_score}/15, tilt {tilt_score:.0f}/10.'
        ),
    })

    custom_result = None
    if custom:
        custom_result = compute_custom(
            custom, system, yield_per_kw_day, monthly_kwh, max_panels, usable_area, rate,
        )

    result = {
        'center_latitude': round(center_lat, 6),
        'center_longitude': round(center_lng, 6),
        'roof_area_sqm': round2(roof_area),
        'usable_area_sqm': round2(usable_area),
        'max_panels': max_panels,
        'max_capacity_kw': round2(capacity_kw),
        'sun_hours': sun_hours,
        'sun_hours_source': sun_source,
        'yield_per_kw_day': round2(yield_per_kw_day),
        'monthly_kwh_use': round2(monthly_kwh),
        'needed_kw': round2(needed_kw),
        'recommended_package_kw': package_kw,
        'system_type': system,
        'panels': panels_for(package_kw) if package_kw else None,
        'package_price': price,
        'annual_kwh': round2(annual_kwh),
        'monthly_savings': round2(monthly_savings),
        'payback_years': round2(payback_years),
        'suitability_score': score,
        'suitability_rating': rating,
        'suitability_text': rating_text,
        'steps': steps,
    }
    if custom_result:
        result['custom'] = custom_result
    return result
import './roof-map.css';
import './custom-estimate.css';

// Shows the result of the roof assessment (from roof_engine.py).
//   result = the calculation: { suitability_score, suitability_rating,
//            suitability_text, recommended_package_kw, steps: [...], ... }
//            When the Partner Installer used Custom (Auto compute), the
//            result also has result.custom (the customer's own size and
//            extra items), shown under the steps next to the estimate.
//   stale  = true when the roof outline or the details were changed after
//            the last Calculate, so the numbers may be old.
//   title  = heading of the card
// The styles are in roof-map.css (the rr- classes) and custom-estimate.css.

function peso(value) {
  const n = Number(value);
  if (value === null || value === undefined || value === '' || Number.isNaN(n)) return '—';
  return `₱${n.toLocaleString('en-PH', { maximumFractionDigits: 0 })}`;
}

function amount(value, unit = '', digits = 1) {
  const n = Number(value);
  if (value === null || value === undefined || value === '' || Number.isNaN(n)) return '—';
  return `${n.toLocaleString('en-PH', { maximumFractionDigits: digits })}${unit}`;
}

// The customer's own request, next to the Partner Installer's estimate
function CustomResult({ custom, base }) {
  const baseKw = base.recommended_package_kw;
  const extras = Array.isArray(custom.extras) ? custom.extras : [];
  const baseTotal = base.package_price;

  const rows = [
    ['System size', baseKw ? `${baseKw} kW` : '—', `${amount(custom.kw, ' kW', 2)}`],
    ['Solar panels', amount(base.panels, ' pcs', 0), amount(custom.panels, ' pcs', 0)],
    ['System price', peso(base.package_price), peso(custom.base_price)],
    ['Extra items', '—', extras.length ? peso(custom.extras_total) : '—'],
    ['Energy per year', amount(base.annual_kwh, ' kWh', 0), amount(custom.annual_kwh, ' kWh', 0)],
    ['Savings per month', peso(base.monthly_savings), peso(custom.monthly_savings)],
    ['Payback', amount(base.payback_years, ' years'), amount(custom.payback_years, ' years')],
  ];

  return (
    <div className="rr-custom">
      <div className="rr-custom-head">
        <h4>Custom request (Auto compute)</h4>
        <p>The customer asked for something different from the estimate. Both are shown so Staff can compare.</p>
      </div>

      <div className="rr-compare" role="table" aria-label="Estimate compared with the custom request">
        <div className="rr-compare-row head" role="row">
          <span>&nbsp;</span>
          <span>Installer estimate</span>
          <span>Custom request</span>
        </div>
        {rows.map(([label, left, right]) => (
          <div className="rr-compare-row" role="row" key={label}>
            <span>{label}</span>
            <span>{left}</span>
            <span>{right}</span>
          </div>
        ))}
        <div className="rr-compare-row" role="row">
          <span>Roof fit</span>
          <span>{base.max_panels != null ? 'Fits the roof' : '—'}</span>
          <span className={custom.fits_roof ? 'good' : 'bad'}>
            {custom.fits_roof ? 'Fits the roof' : 'Does not fit'}
          </span>
        </div>
        <div className="rr-compare-row total" role="row">
          <span>Total price</span>
          <span>{peso(baseTotal)}</span>
          <span>{peso(custom.total_price)}</span>
        </div>
      </div>

      {extras.length > 0 && (
        <ul className="rr-custom-extras">
          {extras.map((item, index) => (
            <li key={`${item.name}-${index}`}>
              <span>
                {item.qty} x {item.name} ({peso(item.unit_price)} each)
              </span>
              <strong>{peso(item.line_total)}</strong>
            </li>
          ))}
        </ul>
      )}

      {custom.note && <p className="rr-custom-note">Note: {custom.note}</p>}

      {Array.isArray(custom.warnings) &&
        custom.warnings.map((text) => (
          <p className="rr-warn" key={text}>
            {text}
          </p>
        ))}

      {Array.isArray(custom.steps) && custom.steps.length > 0 && (
        <>
          <p className="rr-steps-title">How the custom request was worked out</p>
          <ol className="rr-steps">
            {custom.steps.map((step, index) => (
              <li key={step.key || index}>
                <span className="rr-num">{index + 1}</span>
                <div>
                  <div className="rr-step-label">
                    <span>{step.label}</span>
                    <span>{step.value}</span>
                  </div>
                  {step.note && <p className="rr-step-note">{step.note}</p>}
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

export default function RoofResult({ result, stale = false, title = 'Roof assessment result' }) {
  if (!result || !Array.isArray(result.steps)) return null;

  const score = Math.max(0, Math.min(100, Math.round(Number(result.suitability_score) || 0)));
  const rating = String(result.suitability_rating || 'LOW').toLowerCase();
  const scoreTone = rating === 'high' ? '' : rating; // green is the default look
  const packageKw = result.recommended_package_kw;

  const stats = [
    ['Roof area', amount(result.roof_area_sqm, ' sq.m')],
    ['Usable area', amount(result.usable_area_sqm, ' sq.m')],
    ['Panels that fit', amount(result.max_panels, ' pcs', 0)],
    ['Recommended package', packageKw ? `${packageKw} kW` : 'None fits'],
    ['Panels needed', amount(result.panels, ' pcs', 0)],
    ['Energy per year', amount(result.annual_kwh, ' kWh', 0)],
    ['Savings per month', peso(result.monthly_savings)],
    ['Payback', amount(result.payback_years, ' years')],
  ];

  return (
    <section className="rr-card" aria-label={title}>
      {stale && (
        <p className="rr-stale" role="status">
          You changed the roof outline or the details. Press Calculate again to update this result.
        </p>
      )}

      <div className="rr-head">
        <div className={`rr-score ${scoreTone}`}>
          <strong>{score}</strong>
          <small>out of 100</small>
        </div>
        <div className="rr-head-text">
          <h3>{title}</h3>
          <p>
            {result.suitability_text || 'Suitability'}
            {packageKw ? ` · Suggested package: ${packageKw} kW` : ''}
            {result.sun_hours_source ? ` · Sun data: ${result.sun_hours_source}` : ''}
          </p>
        </div>
      </div>

      <div className="rr-stats">
        {stats.map(([label, value]) => (
          <div key={label} className="rr-stat">
            <span>{label}</span>
            <strong>{value}</strong>
          </div>
        ))}
      </div>

      <p className="rr-steps-title">How this was worked out</p>
      <ol className="rr-steps">
        {result.steps.map((step, index) => (
          <li key={step.key || index}>
            <span className="rr-num">{index + 1}</span>
            <div>
              <div className="rr-step-label">
                <span>{step.label}</span>
                <span>{step.value}</span>
              </div>
              {step.note && <p className="rr-step-note">{step.note}</p>}
            </div>
          </li>
        ))}
      </ol>

      {result.custom && <CustomResult custom={result.custom} base={result} />}

      {!packageKw && (
        <p className="rr-warn">
          No package fits this roof. Check the outline, or tell Staff that the roof may not be compatible.
        </p>
      )}
    </section>
  );
}
import { Plus, Trash2, Sparkles } from 'lucide-react';
import './custom-estimate.css';

// Custom (Auto compute)
// For a customer who wants more (or less) than the Partner Installer's
// estimate. The Partner Installer types the size the customer asks for
// and any extra items. The system works out the panels, roof space, price,
// savings and payback when "Calculate" is pressed. The server does the
// final computing again when the sheet is submitted.
//
// This file also has small helpers used by the Assessment Sheet:
//   emptyCustom()     the starting (switched off) state
//   mergeCustom(x)    makes a saved draft safe to use
//   customPayload(c)  what is sent to the server (null when switched off)
//   validateCustom(c) a short message when something is missing, or ''

const PANEL_WATT = 550; // same as roof_engine.py

export function emptyCustom() {
  return { enabled: false, mode: 'kw', kw: '', panels: '', price: '', extras: [], note: '' };
}

export function mergeCustom(saved) {
  const base = emptyCustom();
  if (!saved || typeof saved !== 'object') return base;
  const text = (v) => (typeof v === 'string' ? v : '');
  return {
    enabled: saved.enabled === true,
    mode: saved.mode === 'panels' ? 'panels' : 'kw',
    kw: text(saved.kw),
    panels: text(saved.panels),
    price: text(saved.price),
    extras: Array.isArray(saved.extras)
      ? saved.extras.slice(0, 20).map((e) => ({
          name: text(e?.name).slice(0, 60),
          qty: text(e?.qty) || '1',
          unit_price: text(e?.unit_price),
        }))
      : [],
    note: text(saved.note).slice(0, 300),
  };
}

function isBlankRow(e) {
  return !e.name.trim() && !e.unit_price.trim();
}

export function customPayload(c) {
  if (!c || !c.enabled) return null;
  return {
    mode: c.mode,
    kw: c.mode === 'kw' ? Number(c.kw) : null,
    panels: c.mode === 'panels' ? Number(c.panels) : null,
    price: c.price !== '' ? Number(c.price) : null,
    extras: c.extras
      .filter((e) => !isBlankRow(e))
      .map((e) => ({ name: e.name.trim(), qty: Number(e.qty), unit_price: Number(e.unit_price) })),
    note: c.note.trim(),
  };
}

export function validateCustom(c) {
  if (!c || !c.enabled) return '';
  if (c.mode === 'kw') {
    const kw = Number(c.kw);
    if (c.kw === '' || Number.isNaN(kw) || kw < 0.5 || kw > 100) {
      return 'Custom: enter the system size from 0.5 to 100 kW.';
    }
  } else {
    const panels = Number(c.panels);
    if (c.panels === '' || !Number.isInteger(panels) || panels < 1 || panels > 300) {
      return 'Custom: enter the number of panels (a whole number from 1 to 300).';
    }
  }
  if (c.price !== '' && (Number.isNaN(Number(c.price)) || Number(c.price) < 0)) {
    return 'Custom: the price must be a number that is 0 or more.';
  }
  const rows = c.extras.filter((e) => !isBlankRow(e));
  for (let i = 0; i < rows.length; i += 1) {
    const e = rows[i];
    const qty = Number(e.qty);
    if (!e.name.trim()) return `Custom: enter a name for extra item ${i + 1}.`;
    if (!Number.isInteger(qty) || qty < 1) return `Custom: the quantity of "${e.name.trim()}" must be 1 or more.`;
    if (e.unit_price === '' || Number.isNaN(Number(e.unit_price)) || Number(e.unit_price) < 0) {
      return `Custom: enter the price of "${e.name.trim()}".`;
    }
  }
  return '';
}

function peso(value) {
  return `₱${Number(value || 0).toLocaleString('en-PH', { maximumFractionDigits: 0 })}`;
}

export default function CustomEstimate({ value, onChange }) {
  const c = value;
  const set = (patch) => onChange({ ...c, ...patch });

  // Live numbers while typing
  const kwNumber = Number(c.kw);
  const panelNumber = Number(c.panels);
  const livePanels = c.mode === 'kw' && kwNumber > 0 ? Math.ceil((kwNumber * 1000) / PANEL_WATT) : null;
  const liveKw = c.mode === 'panels' && panelNumber > 0 ? (panelNumber * PANEL_WATT) / 1000 : null;

  const rowTotal = (e) => Math.max(0, Number(e.qty) || 0) * Math.max(0, Number(e.unit_price) || 0);
  const extrasTotal = c.extras.reduce((sum, e) => sum + rowTotal(e), 0);

  function setExtra(index, patch) {
    set({ extras: c.extras.map((e, i) => (i === index ? { ...e, ...patch } : e)) });
  }

  return (
    <div className={`rce-box ${c.enabled ? 'on' : ''}`} id="pias-custom">
      <div className="rce-head">
        <span className="rce-icon">
          <Sparkles size={17} />
        </span>
        <div className="rce-head-text">
          <p className="rce-title">Custom (Auto compute)</p>
          <p className="rce-sub">
            Use this when the customer wants more than your estimate, like a bigger system or extra items.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={c.enabled}
          aria-label="Turn on Custom (Auto compute)"
          className={`rce-switch ${c.enabled ? 'on' : ''}`}
          onClick={() => set({ enabled: !c.enabled })}
        >
          <span />
        </button>
      </div>

      {c.enabled && (
        <div className="rce-body">
          <div className="rce-field">
            <span className="rce-label">The customer wants</span>
            <div className="rce-seg" role="radiogroup" aria-label="How to enter the custom size">
              <button
                type="button"
                role="radio"
                aria-checked={c.mode === 'kw'}
                className={c.mode === 'kw' ? 'on' : ''}
                onClick={() => set({ mode: 'kw' })}
              >
                A system size (kW)
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={c.mode === 'panels'}
                className={c.mode === 'panels' ? 'on' : ''}
                onClick={() => set({ mode: 'panels' })}
              >
                A number of panels
              </button>
            </div>
          </div>

          <div className="rce-grid">
            {c.mode === 'kw' ? (
              <div className="rce-field">
                <label htmlFor="rce-kw">System size</label>
                <div className="rce-input">
                  <input
                    id="rce-kw"
                    type="number"
                    min="0.5"
                    max="100"
                    step="0.1"
                    placeholder="e.g. 7"
                    value={c.kw}
                    onChange={(e) => set({ kw: e.target.value })}
                  />
                  <span>kW</span>
                </div>
                {livePanels && <p className="rce-live">That is {livePanels} panels of {PANEL_WATT} W.</p>}
              </div>
            ) : (
              <div className="rce-field">
                <label htmlFor="rce-panels">Number of panels</label>
                <div className="rce-input">
                  <input
                    id="rce-panels"
                    type="number"
                    min="1"
                    max="300"
                    step="1"
                    placeholder="e.g. 14"
                    value={c.panels}
                    onChange={(e) => set({ panels: e.target.value })}
                  />
                  <span>pcs</span>
                </div>
                {liveKw && <p className="rce-live">That is {liveKw.toFixed(2)} kW.</p>}
              </div>
            )}

            <div className="rce-field">
              <label htmlFor="rce-price">
                System price <span className="rce-optional">(optional)</span>
              </label>
              <div className="rce-input">
                <span className="rce-prefix">₱</span>
                <input
                  id="rce-price"
                  type="number"
                  min="0"
                  step="1"
                  placeholder="Auto from the package prices"
                  value={c.price}
                  onChange={(e) => set({ price: e.target.value })}
                />
              </div>
              <p className="rce-live">Leave it empty and the system estimates the price from the package list.</p>
            </div>
          </div>

          <div className="rce-field">
            <span className="rce-label">Extra items</span>
            {c.extras.length === 0 && (
              <p className="rce-empty">No extra items yet. Add things like more panels, a battery or longer wiring.</p>
            )}
            {c.extras.map((e, i) => (
              <div className="rce-row" key={i}>
                <input
                  className="rce-name"
                  type="text"
                  maxLength={60}
                  placeholder="Item name"
                  aria-label={`Extra item ${i + 1} name`}
                  value={e.name}
                  onChange={(ev) => setExtra(i, { name: ev.target.value })}
                />
                <input
                  className="rce-qty"
                  type="number"
                  min="1"
                  step="1"
                  placeholder="Qty"
                  aria-label={`Extra item ${i + 1} quantity`}
                  value={e.qty}
                  onChange={(ev) => setExtra(i, { qty: ev.target.value })}
                />
                <input
                  className="rce-unit"
                  type="number"
                  min="0"
                  step="1"
                  placeholder="Price each"
                  aria-label={`Extra item ${i + 1} price each`}
                  value={e.unit_price}
                  onChange={(ev) => setExtra(i, { unit_price: ev.target.value })}
                />
                <span className="rce-line">{peso(rowTotal(e))}</span>
                <button
                  type="button"
                  className="rce-remove"
                  aria-label={`Remove extra item ${i + 1}`}
                  onClick={() => set({ extras: c.extras.filter((_, idx) => idx !== i) })}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
            <div className="rce-extras-foot">
              <button
                type="button"
                className="rce-add"
                disabled={c.extras.length >= 20}
                onClick={() => set({ extras: [...c.extras, { name: '', qty: '1', unit_price: '' }] })}
              >
                <Plus size={15} />
                Add extra item
              </button>
              {c.extras.length > 0 && (
                <span className="rce-total">
                  Extra items total: <strong>{peso(extrasTotal)}</strong>
                </span>
              )}
            </div>
          </div>

          <div className="rce-field">
            <label htmlFor="rce-note">
              Note about the request <span className="rce-optional">(optional)</span>
            </label>
            <textarea
              id="rce-note"
              rows={2}
              maxLength={300}
              placeholder="For example: customer wants to add an air conditioner next year."
              value={c.note}
              onChange={(e) => set({ note: e.target.value })}
            />
          </div>

          <p className="rce-hint">
            The result below updates by itself. It shows your estimate and the custom request side by side. You can also press <strong>Calculate</strong>.
          </p>
        </div>
      )}
    </div>
  );
}
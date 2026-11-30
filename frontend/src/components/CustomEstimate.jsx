import { Plus, Minus, Trash2, Sparkles, Zap, LayoutGrid } from 'lucide-react';
import './custom-estimate.css';

// Custom (Auto compute)
// For a customer who wants more (or less) than the Partner Installer's
// estimate. The Partner Installer types the size the customer asks for
// and any extra items. The system works out the panels, roof space, price,
// savings and payback by itself while the Partner Installer types. The server does the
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

const QUICK_ITEMS = ['Battery', 'Extra panels', 'Longer wiring', 'Mounting upgrade'];

function Section({ n, title, hint, children }) {
  return (
    <section className="rce-sec">
      <div className="rce-sec-head">
        <span className="rce-num">{n}</span>
        <div>
          <h5>{title}</h5>
          {hint && <p>{hint}</p>}
        </div>
      </div>
      <div className="rce-sec-body">{children}</div>
    </section>
  );
}

export default function CustomEstimate({ value, onChange, busy = false }) {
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

  // The + and - buttons next to the size
  function bump(direction) {
    if (c.mode === 'kw') {
      const next = Math.max(0.5, Math.round(((Number(c.kw) || 0) + direction * 0.5) * 10) / 10);
      set({ kw: String(next) });
    } else {
      const next = Math.max(1, Math.round((Number(c.panels) || 0) + direction));
      set({ panels: String(next) });
    }
  }

  function addExtra(name = '') {
    if (c.extras.length >= 20) return;
    set({ extras: [...c.extras, { name, qty: '1', unit_price: '' }] });
  }

  const sizeKw = c.mode === 'kw' ? (kwNumber > 0 ? kwNumber : null) : liveKw;
  const sizePanels = c.mode === 'kw' ? livePanels : panelNumber > 0 ? panelNumber : null;

  return (
    <div className={`rce-box ${c.enabled ? 'on' : ''}`} id="pias-custom">
      <div className="rce-head">
        <span className="rce-icon">
          <Sparkles size={18} />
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
          <Section n="1" title="What does the customer want?" hint="Pick how the customer says it, then type the number.">
            <div className="rce-choices" role="radiogroup" aria-label="How to enter the custom size">
              <button
                type="button"
                role="radio"
                aria-checked={c.mode === 'kw'}
                className={`rce-choice ${c.mode === 'kw' ? 'on' : ''}`}
                onClick={() => set({ mode: 'kw' })}
              >
                <Zap size={18} />
                <span>
                  <strong>System size</strong>
                  <em>Example: 7 kW</em>
                </span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={c.mode === 'panels'}
                className={`rce-choice ${c.mode === 'panels' ? 'on' : ''}`}
                onClick={() => set({ mode: 'panels' })}
              >
                <LayoutGrid size={18} />
                <span>
                  <strong>Number of panels</strong>
                  <em>Example: 10 panels</em>
                </span>
              </button>
            </div>

            <div className="rce-size">
              <button type="button" className="rce-step" aria-label="Less" onClick={() => bump(-1)}>
                <Minus size={18} />
              </button>
              <div className="rce-size-input">
                {c.mode === 'kw' ? (
                  <input
                    id="rce-kw"
                    type="number"
                    min="0.5"
                    max="100"
                    step="0.1"
                    inputMode="decimal"
                    placeholder="0"
                    aria-label="System size in kW"
                    value={c.kw}
                    onChange={(e) => set({ kw: e.target.value })}
                  />
                ) : (
                  <input
                    id="rce-panels"
                    type="number"
                    min="1"
                    max="300"
                    step="1"
                    inputMode="numeric"
                    placeholder="0"
                    aria-label="Number of panels"
                    value={c.panels}
                    onChange={(e) => set({ panels: e.target.value })}
                  />
                )}
                <span>{c.mode === 'kw' ? 'kW' : 'panels'}</span>
              </div>
              <button type="button" className="rce-step" aria-label="More" onClick={() => bump(1)}>
                <Plus size={18} />
              </button>
            </div>
            {c.mode === 'kw' && livePanels && (
              <p className="rce-live">That is {livePanels} panels of {PANEL_WATT} W.</p>
            )}
            {c.mode === 'panels' && liveKw && <p className="rce-live">That is {liveKw.toFixed(2)} kW.</p>}
          </Section>

          <Section n="2" title="System price" hint="Optional. Leave it empty and the system uses the package prices.">
            <div className="rce-input">
              <span className="rce-prefix">₱</span>
              <input
                id="rce-price"
                type="number"
                min="0"
                step="1"
                inputMode="numeric"
                placeholder="Auto from the package prices"
                aria-label="System price"
                value={c.price}
                onChange={(e) => set({ price: e.target.value })}
              />
            </div>
          </Section>

          <Section n="3" title="Extra items" hint="Things the customer wants on top, like a battery.">
            <div className="rce-quick" aria-label="Quick add">
              {QUICK_ITEMS.map((name) => (
                <button
                  key={name}
                  type="button"
                  disabled={c.extras.length >= 20}
                  onClick={() => addExtra(name)}
                >
                  <Plus size={13} />
                  {name}
                </button>
              ))}
            </div>

            {c.extras.length === 0 ? (
              <p className="rce-empty">No extra items yet. Tap one above or add your own.</p>
            ) : (
              <div className="rce-rows">
                <div className="rce-row-labels" aria-hidden="true">
                  <span>Item</span>
                  <span>Qty</span>
                  <span>Price each</span>
                  <span>Total</span>
                  <span />
                </div>
                {c.extras.map((e, i) => (
                  <div className="rce-row" key={i}>
                    <label className="rce-cell name">
                      <span>Item</span>
                      <input
                        type="text"
                        maxLength={60}
                        placeholder="Item name"
                        aria-label={`Extra item ${i + 1} name`}
                        value={e.name}
                        onChange={(ev) => setExtra(i, { name: ev.target.value })}
                      />
                    </label>
                    <label className="rce-cell qty">
                      <span>Qty</span>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        inputMode="numeric"
                        placeholder="1"
                        aria-label={`Extra item ${i + 1} quantity`}
                        value={e.qty}
                        onChange={(ev) => setExtra(i, { qty: ev.target.value })}
                      />
                    </label>
                    <label className="rce-cell unit">
                      <span>Price each</span>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        inputMode="numeric"
                        placeholder="0"
                        aria-label={`Extra item ${i + 1} price each`}
                        value={e.unit_price}
                        onChange={(ev) => setExtra(i, { unit_price: ev.target.value })}
                      />
                    </label>
                    <div className="rce-cell line">
                      <span>Total</span>
                      <strong>{peso(rowTotal(e))}</strong>
                    </div>
                    <button
                      type="button"
                      className="rce-remove"
                      aria-label={`Remove extra item ${i + 1}`}
                      onClick={() => set({ extras: c.extras.filter((_, idx) => idx !== i) })}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <button type="button" className="rce-add" disabled={c.extras.length >= 20} onClick={() => addExtra('')}>
              <Plus size={15} />
              Add another item
            </button>
          </Section>

          <Section n="4" title="Note" hint="Optional. Anything the Staff should know about this request.">
            <textarea
              id="rce-note"
              rows={2}
              maxLength={300}
              placeholder="For example: customer wants to add an air conditioner next year."
              aria-label="Note about the request"
              value={c.note}
              onChange={(e) => set({ note: e.target.value })}
            />
          </Section>

          <div className="rce-summary" aria-live="polite">
            <div>
              <span>Size</span>
              <strong>{sizeKw ? `${Number(sizeKw.toFixed(2))} kW` : '-'}</strong>
            </div>
            <div>
              <span>Panels</span>
              <strong>{sizePanels ? `${sizePanels} pcs` : '-'}</strong>
            </div>
            <div>
              <span>Extra items</span>
              <strong>{peso(extrasTotal)}</strong>
            </div>
            <p className={`rce-status ${busy ? 'busy' : ''}`}>
              {busy ? 'Updating the estimate...' : 'The estimate below updates by itself.'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
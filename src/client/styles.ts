export const styles = `
[data-composer-card]:has([data-dsh-fyi-suggestion]) [data-composer-placeholder] { visibility: hidden !important; }
.dshysk-anchor {
  position: relative;
  height: 0;
  width: calc(100% - 24px);
  max-width: var(--dsh-composer-card-max-width, 712px);
  margin-inline: auto;
  z-index: 8;
  font: inherit;
  --dshysk-accent: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #5686fe);
  --dshysk-border: var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 14%, transparent));
  --dshysk-surface: var(--dsw-alias-bg-layer-1, Canvas);
}
.dshysk-card, .dshysk-trigger {
  position: absolute;
  bottom: 12px;
  left: 0;
  box-sizing: border-box;
  background: var(--dshysk-surface);
  color: inherit;
  border: 1px solid var(--dshysk-border);
  box-shadow: 0 8px 28px rgb(0 0 0 / 16%);
}
.dshysk-card {
  width: min(560px, 100%);
  border-radius: 14px;
  padding: 14px 16px 12px;
  font-size: 14px;
  line-height: 1.65;
}
.dshysk-header, .dshysk-label, .dshysk-trigger, .dshysk-actions {
  display: flex;
  align-items: center;
}
.dshysk-header { justify-content: space-between; margin-bottom: 8px; }
.dshysk-label { gap: 8px; font-size: 12px; font-weight: 500; }
.dshysk-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--dshysk-accent) 12%, transparent);
  color: var(--dshysk-accent);
  font: 600 12px Georgia, serif;
}
.dshysk-card button, .dshysk-trigger {
  appearance: none;
  font: inherit;
  font-size: 12px;
  color: inherit;
  cursor: pointer;
  text-decoration: none;
}
.dshysk-collapse {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  opacity: .65;
}
.dshysk-content {
  max-height: min(42vh, 320px);
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.dshysk-card p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.dshysk-summary { font-weight: 500; }
.dshysk-explanation {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--dshysk-border);
  font-size: 13px;
}
.dshysk-explanation section + section { margin-top: 12px; }
.dshysk-explanation h4 { margin: 0 0 6px; font-size: 13px; font-weight: 600; }
.dshysk-explanation p + p, .dshysk-explanation pre { margin-top: 8px; }
.dshysk-explanation pre { overflow: auto; font-size: 12px; line-height: 1.5; }
.dshysk-actions { gap: 6px; flex-wrap: wrap; margin-top: 12px; }
.dshysk-actions button {
  min-height: 30px;
  padding: 4px 10px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
}
.dshysk-actions button.dshysk-primary {
  color: var(--dshysk-accent);
  background: color-mix(in srgb, var(--dshysk-accent) 10%, transparent);
  border-color: color-mix(in srgb, var(--dshysk-accent) 16%, transparent);
}
.dshysk-actions > span { width: 100%; font-size: 12px; opacity: .65; }
.dshysk-card button:hover, .dshysk-trigger:hover {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 7%, transparent));
}
.dshysk-card button:focus-visible, .dshysk-trigger:focus-visible {
  outline: 2px solid var(--dshysk-accent);
  outline-offset: 2px;
}
.dshysk-card button:disabled { opacity: .55; cursor: not-allowed; }
.dshysk-card .dshysk-status { margin-top: 10px; font-size: 12px; opacity: .7; }
.dshysk-trigger { gap: 8px; border-radius: 20px; padding: 7px 12px; line-height: 18px; }
.dshysk-settings {
  container: dshysk-settings / inline-size;
  width: 100%;
  max-width: 640px;
  box-sizing: border-box;
  font: inherit;
  font-size: 14px;
  line-height: 1.55;
  --dshysk-settings-accent: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #5686fe);
  --dshysk-settings-border: var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 14%, transparent));
  --dshysk-settings-muted: color-mix(in srgb, currentColor 65%, transparent);
  --dshysk-settings-control: color-mix(in srgb, currentColor 4%, transparent);
}
.dshysk-settings *, .dshysk-settings *::before { box-sizing: border-box; }
.dshysk-settings-header { padding: 14px 0 16px; }
.dshysk-settings h3 { margin: 0; font-size: 20px; font-weight: 600; line-height: 1.4; letter-spacing: -.3px; }
.dshysk-settings p { margin: 0; }
.dshysk-settings-header p { margin-top: 8px; color: var(--dshysk-settings-muted); font-size: 13px; }
.dshysk-settings-rows { border-top: 1px solid var(--dshysk-settings-border); }
.dshysk-setting-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 240px;
  align-items: center;
  gap: 24px;
  padding: 14px 0;
  border-bottom: 1px solid var(--dshysk-settings-border);
}
.dshysk-setting-toggle { grid-template-columns: minmax(0, 1fr) auto; cursor: pointer; }
.dshysk-setting-copy { display: grid; gap: 5px; min-width: 0; }
.dshysk-setting-title { font-size: 14px; font-weight: 500; }
.dshysk-setting-description { font-size: 12px; line-height: 1.6; color: var(--dshysk-settings-muted); }
.dshysk-settings .dshysk-switch {
  appearance: none;
  width: 36px;
  height: 20px;
  flex-shrink: 0;
  margin: 0;
  padding: 2px;
  border: 0;
  border-radius: 20px;
  background: color-mix(in srgb, currentColor 24%, transparent);
  cursor: pointer;
}
.dshysk-settings .dshysk-switch::before {
  content: '';
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 3px rgb(0 0 0 / 15%);
}
.dshysk-settings .dshysk-switch:checked { background: var(--dshysk-settings-accent); }
.dshysk-settings .dshysk-switch:checked::before { transform: translateX(16px); }
.dshysk-select-wrap { position: relative; min-width: 0; }
.dshysk-settings select {
  appearance: none;
  color-scheme: inherit;
  width: 100%;
  min-width: 0;
  height: 36px;
  padding: 0 32px 0 12px;
  border: 1px solid var(--dshysk-settings-border);
  border-radius: 8px;
  background: var(--dshysk-settings-control);
  color: inherit;
  font: inherit;
  font-size: 13px;
  text-overflow: ellipsis;
  cursor: pointer;
}
/* 原生弹出列表有独立背景，不能把控件的半透明底色叠在系统默认的白底上。 */
.dshysk-settings select :is(option, optgroup) {
  background-color: var(--dsw-alias-bg-layer-2, Canvas);
  color: var(--dsw-alias-label-primary, CanvasText);
}
.dshysk-select-chevron { position: absolute; right: 10px; top: 10px; width: 16px; height: 16px; pointer-events: none; opacity: .6; }
.dshysk-select-chevron path, .dshysk-refresh path { fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.dshysk-model-picker { display: grid; min-width: 0; gap: 6px; }
.dshysk-model-controls { display: flex; align-items: center; gap: 8px; min-width: 0; }
.dshysk-save-error { font-size: 12px; color: var(--dsw-alias-text-error, #d55b5b); }
.dshysk-model-controls .dshysk-select-wrap { flex: 1; }
.dshysk-settings .dshysk-refresh {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  appearance: none;
  flex: 0 0 36px;
  width: 36px;
  height: 36px;
  margin: 0;
  padding: 0;
  border: 1px solid var(--dshysk-settings-border);
  border-radius: 8px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.dshysk-refresh svg { width: 18px; height: 18px; }
.dshysk-settings select:hover, .dshysk-settings .dshysk-refresh:hover { background: color-mix(in srgb, currentColor 7%, transparent); }
.dshysk-settings select:focus-visible, .dshysk-settings .dshysk-switch:focus-visible, .dshysk-settings .dshysk-refresh:focus-visible {
  outline: 2px solid var(--dshysk-settings-accent);
  outline-offset: 3px;
}
.dshysk-settings select:disabled, .dshysk-settings .dshysk-switch:disabled, .dshysk-settings .dshysk-refresh:disabled { opacity: .5; cursor: wait; }
.dshysk-settings > .dshysk-settings-status { margin: 9px 0 0; }
.dshysk-settings-status { min-height: 20px; font-size: 12px; color: var(--dshysk-settings-muted); }
.dshysk-settings-message { margin: 20px 0; font: inherit; font-size: 13px; }
.dshysk-number-controls { display: grid; gap: 8px; min-width: 0; }
.dshysk-topics .dshysk-search { margin-top: 8px; }
.dshysk-settings .dshysk-number-input, .dshysk-settings .dshysk-search {
  width: 100%; min-width: 0; height: 36px; padding: 0 12px;
  border: 1px solid var(--dshysk-settings-border); border-radius: 8px;
  background: var(--dshysk-settings-control); color: inherit; font: inherit; font-size: 13px;
}
.dshysk-number-input[aria-invalid="true"] { border-color: var(--dsw-alias-text-error, #d55b5b); }
.dshysk-topics { padding-top: 16px; }
.dshysk-scopes { margin-top: 10px; }
.dshysk-topic-confirm p, .dshysk-setting-description { overflow-wrap: anywhere; }
.dshysk-topics-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 6px; }
.dshysk-settings h4 { margin: 0; font-size: 14px; font-weight: 500; }
.dshysk-topic-group { border-bottom: 1px solid var(--dshysk-settings-border); }
.dshysk-topic-row { display: flex; align-items: baseline; gap: 12px; }
.dshysk-topic-row details { min-width: 0; flex: 1; }
.dshysk-topic-row summary { padding: 14px 0; cursor: pointer; font-size: 13px; }
.dshysk-topic-count { margin-left: 8px; font-size: 12px; color: var(--dshysk-settings-muted); }
.dshysk-topic-list { margin: 0 0 14px; padding-left: 24px; max-height: 220px; overflow: auto; overscroll-behavior: contain; font-size: 12px; }
.dshysk-topic-list li { padding: 4px 0; overflow-wrap: anywhere; }
.dshysk-topic-empty { padding-bottom: 14px; font-size: 12px; color: var(--dshysk-settings-muted); }
.dshysk-topic-confirm { padding: 0 0 12px; }
.dshysk-topic-confirm > div { display: flex; gap: 8px; margin-top: 8px; }
.dshysk-settings .dshysk-text-button {
  appearance: none; flex-shrink: 0; border: 0; border-radius: 6px; padding: 5px 8px;
  background: transparent; color: var(--dshysk-settings-accent); font: inherit; font-size: 12px; cursor: pointer;
}
.dshysk-settings .dshysk-text-button:hover { background: color-mix(in srgb, currentColor 7%, transparent); }
.dshysk-settings .dshysk-text-button:disabled, .dshysk-settings .dshysk-number-input:disabled { opacity: .5; cursor: wait; }
.dshysk-settings .dshysk-search:focus-visible, .dshysk-settings .dshysk-text-button:focus-visible, .dshysk-settings .dshysk-number-input:focus-visible, .dshysk-topic-row summary:focus-visible {
  outline: 2px solid var(--dshysk-settings-accent); outline-offset: 3px;
}
.dshysk-topics > .dshysk-settings-status { margin-top: 10px; }
@container dshysk-settings (max-width: 480px) {
  .dshysk-setting-row { grid-template-columns: minmax(0, 1fr); gap: 10px; padding: 14px 0; }
  .dshysk-setting-toggle { grid-template-columns: minmax(0, 1fr) auto; gap: 20px; }
}
.dshysk-toolbar {
  appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  padding: 4px 7px; border: 0; border-radius: 7px; background: transparent; color: inherit;
  font: inherit; font-size: 12px; font-weight: 600; line-height: 20px; cursor: pointer; white-space: nowrap;
}
.dshysk-toolbar span { color: inherit; font-size: 11px; }
.dshysk-toolbar:hover, .dshysk-toolbar[aria-expanded=true] { background: color-mix(in srgb, currentColor 9%, transparent); }
.dshysk-toolbar:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; }
.dshysk-card .dshysk-save, .dshysk-source button, .dshysk-later button {
  border: 0; border-radius: 6px; color: var(--dshysk-accent); background: transparent;
  padding: 4px 7px; overflow-wrap: anywhere; text-align: start;
}
.dshysk-card .dshysk-save { margin-inline-start: auto; margin-inline-end: 4px; }
.dshysk-source { font-size: 12px; margin-top: 5px; }
.dshysk-source span { opacity: .75; }
.dshysk-source button { padding-inline: 0; }
.dshysk-quote { background: color-mix(in srgb, currentColor 5%, transparent); border-radius: 8px; padding: 9px 11px; }
.dshysk-quote small { display: block; opacity: .78; margin-top: 4px; font-size: 11px; }
.dshysk-options { font-size: 12px; margin-block: 8px 2px; }
.dshysk-options summary { cursor: pointer; opacity: .8; }
.dshysk-options .dshysk-actions { margin-top: 3px; }
.dshysk-options .dshysk-actions button { padding: 2px 8px; border-color: var(--dshysk-border); }
.dshysk-card.dshysk-panel { left: auto; right: 0; width: min(390px, 100%); font-size: 13px; }
.dshysk-panel .dshysk-content { max-height: min(50vh, 420px); padding: 2px; }
.dshysk-panel .dshysk-actions { gap: 4px; margin-top: 8px; }
.dshysk-panel .dshysk-actions button { padding: 4px 8px; }
.dshysk-panel .dshysk-collapse { font-size: 19px; }
.dshysk-metric { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 5px; font-size: 12px; }
.dshysk-metric > span:last-child { opacity: .8; }
.dshysk-metrics { display: grid; gap: 5px; padding-block: 10px; border-block: 1px solid var(--dshysk-border); margin-block: 12px; font-variant-numeric: tabular-nums; }
.dshysk-reason { color: var(--dshysk-accent); font-size: 13px; }
.dshysk-later { display: flex; align-items: baseline; gap: 5px; margin-top: 10px; font-size: 12px; }
.dshysk-later p { flex: 1; min-width: 0; }
.dshysk-later > div { max-width: 45%; text-align: end; }
.dshysk-later button { padding: 3px 5px; }
.dshysk-later button:last-child { color: inherit; opacity: .75; }
.dshysk-history { margin: 10px 0 12px; padding: 8px 10px; border: 1px solid var(--dshysk-border); border-radius: 9px; font-size: 12px; }
.dshysk-history > summary { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; cursor: pointer; list-style: none; }
.dshysk-history > summary::-webkit-details-marker, .dshysk-history-item > summary::-webkit-details-marker { display: none; }
.dshysk-history > summary::before, .dshysk-history-item > summary::before {
  content: ''; flex: 0 0 auto; width: 5px; height: 5px; opacity: .65;
  border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(-45deg);
}
.dshysk-history[open] > summary::before, .dshysk-history-item[open] > summary::before { transform: rotate(45deg); }
.dshysk-history > summary strong { font-weight: 600; }
.dshysk-history > summary > span { margin-left: auto; font-size: 11px; opacity: .65; }
.dshysk-history-body { margin-top: 6px; }
.dshysk-history-list { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; }
.dshysk-history-list > li + li { border-top: 1px solid var(--dshysk-border); }
.dshysk-history-item > summary { display: flex; align-items: flex-start; gap: 6px; padding: 7px 2px; cursor: pointer; list-style: none; border-radius: 6px; }
.dshysk-history-item > summary::before { width: 4px; height: 4px; margin-top: 5px; }
.dshysk-history-line { flex: 1; min-width: 0; display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow-wrap: anywhere; }
.dshysk-history-tag { flex: 0 0 auto; padding: 1px 5px; border: 1px solid var(--dshysk-border); border-radius: 4px; font-size: 10px; line-height: 1.5; opacity: .7; white-space: nowrap; }
.dshysk-history-detail { padding: 0 4px 9px 16px; }
.dshysk-history-full { font-weight: 500; overflow-wrap: anywhere; }
.dshysk-history-meta { display: flex; flex-wrap: wrap; gap: 2px 10px; margin-top: 4px; font-size: 11px; opacity: .68; font-variant-numeric: tabular-nums; }
.dshysk-history-detail .dshysk-explanation { margin-top: 8px; padding-top: 8px; }
.dshysk-history-empty, .dshysk-history-state { font-size: 12px; opacity: .7; }
.dshysk-history-state { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 4px; }
.dshysk-history-state button { flex: 0 0 auto; border: 1px solid var(--dshysk-border); border-radius: 6px; padding: 2px 8px; background: transparent; color: var(--dshysk-accent); }
.dshysk-history summary:focus-visible { outline: 2px solid var(--dshysk-accent); outline-offset: 2px; border-radius: 6px; }
@media (prefers-reduced-motion: no-preference) {
  .dshysk-history > summary::before, .dshysk-history-item > summary::before { transition: transform .15s ease; }
}
`

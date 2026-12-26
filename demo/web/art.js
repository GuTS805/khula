// The drawings. Plain SVG, styled and moved by the style sheet.

const FACE = `
  <g class="eyes"><circle cx="66" cy="74" r="3.6"/><circle cx="94" cy="74" r="3.6"/></g>
  <path class="mouth happy" d="M67 89q13 13 26 0"/>
  <path class="mouth sad" d="M69 96q11 -10 22 0"/>
  <path class="mouth flat" d="M70 92h20"/>`;

export const asha = () => `
<svg class="person" viewBox="0 0 160 160" aria-hidden="true">
  <path fill="#2b1734" d="M80 20c-33 0-44 25-42 52 1 25-6 44-14 56h112c-8-12-15-31-14-56 2-27-9-52-42-52z"/>
  <path fill="#d6246e" d="M14 160c2-32 26-42 66-42s64 10 66 42z"/>
  <path fill="#a91553" d="M104 120c24 5 40 16 42 40h-32z"/>
  <path fill="#b9754a" d="M68 98h24v22q-12 14-24 0z"/>
  <ellipse cx="80" cy="74" rx="30" ry="34" fill="#d4925f"/>
  <path fill="#2b1734" d="M48 72c0-28 14-38 33-38 20 0 32 12 31 38-12-6-26-15-32-27-5 13-17 22-32 27z"/>
  <circle cx="80" cy="57" r="2.6" fill="#d6246e"/>
  <circle cx="49" cy="88" r="3.4" fill="#ffd23f"/><circle cx="111" cy="88" r="3.4" fill="#ffd23f"/>
  ${FACE}
</svg>`;

export const lender = () => `
<svg class="person" viewBox="0 0 160 160" aria-hidden="true">
  <path fill="#fff" d="M14 160c2-32 26-42 66-42s64 10 66 42z"/>
  <path fill="#dcd5ea" d="M104 120c24 5 40 16 42 40h-32z"/>
  <path fill="#2f5bd0" d="M74 122h12l5 38H69z"/>
  <path fill="#96603a" d="M68 98h24v22q-12 12-24 0z"/>
  <ellipse cx="80" cy="74" rx="31" ry="34" fill="#b97a4c"/>
  <path fill="#3a2a45" d="M47 72c-4-32 12-44 34-44 24 0 36 14 32 44-5-6-7-15-9-21-16 3-34 3-48-1-3 7-5 15-9 22z"/>
  ${FACE}
  <path fill="#3a2a45" d="M80 82c-7-5-16-2-19 4 7 2 14 1 19-1 5 2 12 3 19 1-3-6-12-9-19-4z"/>
  <g fill="none" stroke="#2b1734" stroke-width="3"><circle cx="66" cy="73" r="10"/><circle cx="94" cy="73" r="10"/><path d="M76 72q4-3 8 0"/></g>
</svg>`;

const coins = Array.from({ length: 5 }, (_, row) =>
  Array.from({ length: 4 }, (_, i) => {
    const x = 24 + i * 22 + (row % 2) * 6;
    const y = 50 + row * 18;
    return `<circle cx="${x}" cy="${y}" r="12.5" fill="#e08a00"/><circle cx="${x}" cy="${y - 2}" r="12.5" fill="#ffc72e"/><circle cx="${x}" cy="${y - 2}" r="7.5" fill="none" stroke="#e08a00" stroke-width="2"/>`;
  }).join(""),
).join("");

/** `id` keeps the clip shapes of two jars on one page apart. */
export const jar = (id) => `
<svg class="jar" viewBox="0 0 120 146" aria-hidden="true">
  <clipPath id="${id}"><path d="M24 26h72c14 10 16 18 16 34v62q0 18-18 18H26q-18 0-18-18V60c0-16 2-24 16-34z"/></clipPath>
  <g clip-path="url(#${id})"><path fill="#fff" fill-opacity=".72" d="M0 0h120v146H0z"/><g class="coins">${coins}</g></g>
  <path fill="none" stroke="#2b1734" stroke-width="4" d="M24 26h72c14 10 16 18 16 34v62q0 18-18 18H26q-18 0-18-18V60c0-16 2-24 16-34z"/>
  <path fill="none" stroke="#fff" stroke-opacity=".6" stroke-width="6" stroke-linecap="round" d="M20 62v44"/>
  <rect x="20" y="8" width="80" height="18" rx="6" fill="#2f5bd0" stroke="#2b1734" stroke-width="4"/>
</svg>`;

export const lock = `
<svg class="lock" viewBox="0 0 48 52" aria-hidden="true">
  <path class="bow" d="M13 25V16a11 11 0 0 1 22 0v9"/><rect x="5" y="24" width="38" height="25" rx="7"/><circle class="hole" cx="24" cy="36" r="4"/>
</svg>`;

const screen = `<div class="screen">${lock}<strong class="big"></strong><span class="small"></span></div>`;

const scooter = `
<svg class="ride" viewBox="0 0 260 176" aria-hidden="true">
  <ellipse cx="132" cy="168" rx="116" ry="7" fill="#2b1734" opacity=".16"/>
  <path fill="none" stroke="#2b1734" stroke-width="9" stroke-linecap="round" d="M208 138 184 34M168 30l26-6"/>
  <path fill="#2f5bd0" d="M30 128c-6-40 26-54 80-52l12 40h34c10 0 14-6 14-16l-4-52c22 4 34 40 30 76l-8 10H60z"/>
  <path fill="#2246a6" d="M30 128c0-10 2-18 6-25 18 16 60 20 86 13h34c10 0 14-6 14-16l1 10c0 14-6 22-18 24H60z"/>
  <path fill="#2b1734" d="M38 76c0-10 8-14 20-14h44c8 0 12 5 12 14z"/>
  <path fill="#2f5bd0" d="M176 116c10-22 46-22 60 4l-8 4c-14-14-32-14-44 0z"/>
  <circle cx="192" cy="48" r="9" fill="#ffc72e" stroke="#2b1734" stroke-width="4"/>
  <g class="wheel"><circle cx="62" cy="142" r="25" fill="#2b1734"/><circle cx="62" cy="142" r="11" fill="#fff"/><path stroke="#2b1734" stroke-width="3" d="M62 131v22M51 142h22"/></g>
  <g class="wheel"><circle cx="208" cy="142" r="25" fill="#2b1734"/><circle cx="208" cy="142" r="11" fill="#fff"/><path stroke="#2b1734" stroke-width="3" d="M208 131v22M197 142h22"/></g>
</svg>`;

export const device = (thing) =>
  thing === "phone"
    ? `<div class="phone"><i class="ear"></i>${screen}</div>`
    : `<div class="scooter">${screen}${scooter}</div>`;

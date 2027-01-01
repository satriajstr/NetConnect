const paths = {
  chat: '<path d="M21 11.5a9 9 0 0 1-9 9 10 10 0 0 1-3.7-.7L3 21l1.2-5.3a10 10 0 0 1-.7-3.7 9 9 0 0 1 9-9 9 9 0 0 1 8.5 8.5Z"/><path d="M8 10h8m-8 4h6"/>',
  phone: '<path d="M7 3h3l1.5 5-2 1.5a13 13 0 0 0 5 5l1.5-2 5 1.5v3a4 4 0 0 1-4.5 4A18 18 0 0 1 3 7.5 4 4 0 0 1 7 3Z"/>',
  video: '<rect x="3" y="5" width="12" height="14" rx="2"/><path d="m15 9 6-3v12l-6-3"/>',
  people: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2m2-15a3 3 0 0 1 0 6m2 3a4 4 0 0 1 2 4v2"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2"/>',
  exit: '<path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5m5-12 4 4-4 4m4-4H8"/>',
  gauge: '<path d="M4 19a9 9 0 1 1 16 0H4Zm8-4 4-5M6 12h1m10 0h1M12 7v1"/><circle cx="12" cy="15" r="1"/>',
  dashboard: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M3 9h18M10 9v12"/>',
  pulse: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M6 13h3l2-4 2 6 2-3h3"/>',
  settings: '<path d="M10 3h4l.6 2.6 2 .9 2.2-1.2 2.8 2.8-1.2 2.2.9 2 2.6.6v4l-2.6.6-.9 2 1.2 2.2-2.8 2.8-2.2-1.2-2 .9-.6 2.6h-4l-.6-2.6-2-.9-2.2 1.2-2.8-2.8 1.2-2.2-.9-2L1 17v-4l2.6-.6.9-2-1.2-2.2 2.8-2.8 2.2 1.2 2-.9L10 3Z" transform="translate(1.4 -1.7) scale(.88)"/><circle cx="12" cy="11.5" r="3"/>',
  edit: '<path d="m4 16 11-11 4 4L8 20H4v-4Zm9-9 4 4m-1-7 2-2 4 4-2 2"/>',
  stats: '<path d="M4 4v16h16M9 16v-4m5 4V8m5 8V5"/>',
  server: '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01m4-10h6m-6 10h6"/>',
  invite: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  back: '<path d="m14 6-6 6 6 6"/>',
  up: '<path d="m6 14 6-6 6 6"/>',
  send: '<path d="m3 4 18 8-18 8 4-8-4-8Zm4 8h14"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  save: '<path d="M5 3h12l4 4v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm2 0v6h9V3M7 21v-8h10v8"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2"/>',
  key: '<circle cx="8" cy="9" r="4"/><path d="m11 12 8 8m-3-4 2-2m-4 0 2-2"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v3"/>',
  muted: '<path d="m4 4 16 16m-1-9a7 7 0 0 1-2 5m-5 2v3M5 11a7 7 0 0 0 9 7m1-6V6a3 3 0 0 0-5-2"/>',
  cameraOff: '<path d="m3 3 18 18M9 5h4a2 2 0 0 1 2 2v4l6-4v10m-6 1v1H5a2 2 0 0 1-2-2V7"/>',
  volume: '<path d="M3 9v6h4l5 4V5L7 9H3Zm13 0a4 4 0 0 1 0 6m2-9a8 8 0 0 1 0 12"/>',
  hangup: '<path d="M3 16v-3a12 12 0 0 1 18 0v3h-5v-3a10 10 0 0 0-8 0v3H3Z"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/>',
};

export function labelIcon(control, name, label) {
  control.classList.add('icon-button');
  control.setAttribute('aria-label', label);
  control.title = label;
  control.innerHTML = `<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
  return control;
}

export function mountIcons(root) {
  for (const control of root.querySelectorAll('[data-icon]')) labelIcon(control, control.dataset.icon, control.getAttribute('aria-label'));
}

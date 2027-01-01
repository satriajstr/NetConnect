import { canCall, mountCalls } from './calls.js';
import { performanceChart } from './performance-chart.js';
import { mountGroupCalls } from './group-calls.js';
import { labelIcon, mountIcons } from './icons.js';

const root = document.querySelector('#app');
const $ = (selector, parent = document) => parent.querySelector(selector);
const notice = $('#notice');
const access = () => location.assign('/');

function status(text, error = false, target = notice) {
  target.textContent = text;
  target.hidden = !text;
  target.dataset.error = String(error);
}

async function api(path, method = 'GET', body, timeout = 12000) {
  let response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method, credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { 'X-NetConnect-Client': 'web', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('The server could not be reached. Check your connection.');
  }
  const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && ['/chat', '/admin'].includes(location.pathname)) access();
    throw Object.assign(new Error(data.message ?? 'The server could not process the request.'), { code: data.code, status: response.status });
  }
  return data;
}

function showTemplate(id) {
  root.replaceChildren($(id).content.cloneNode(true));
  mountIcons(root);
  root.setAttribute('aria-busy', 'false');
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function action(button, run, output = notice) {
  button.type = 'button';
  button.addEventListener('click', () => perform(button, run, output));
  return button;
}

async function perform(button, run, output = notice) {
  button.disabled = true;
  status('', false, output);
  try { await run(); }
  catch (error) { status(error.message, true, output); }
  finally { button.disabled = false; }
}

function submit(form, run, output = notice) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    const button = $('button:not([type=button])', form);
    if (button.disabled) return;
    const data = Object.fromEntries(new FormData(form));
    void perform(button, () => run(data), output);
  });
}

const credentials = [
  ['username', 'Username', 'text', 'username', 32],
  ['contact', 'Email or phone number', 'text', 'email', 254],
  ['password', 'Password', 'password', 'new-password', 128],
];
const loginField = ['login', 'Username, email or phone number', 'text', 'username', 254];
const modes = {
  login: { title: 'Sign in', intro: 'Sign in to NetConnect on your local network.', fields: [loginField, ['password', 'Password', 'password', 'current-password', 128]], links: [['join', 'Join with a code'], ['forgot', 'Forgot your password?']] },
  setup: { title: 'Set up the first administrator', intro: 'Enter the setup code displayed on the server PC.', fields: [['code', 'Setup code', 'text', 'off', 43], ...credentials], links: [], button: 'Create administrator' },
  join: { title: 'Join with an invitation', intro: 'Ask your administrator for a one-time invitation code.', fields: [['inviteCode', 'Invitation code', 'text', 'off', 43], ...credentials], links: [['login', 'Back to sign-in']], button: 'Join' },
  forgot: { title: 'Reset your password', intro: 'Request a verification code or use a recovery code from your administrator.', fields: [loginField], links: [['reset', 'I have a code'], ['login', 'Back to sign-in']], button: 'Request code' },
  reset: { title: 'Set a new password', intro: 'Enter the code you received by email, text message, or from your administrator.', fields: [loginField, ['code', 'Recovery code', 'text', 'one-time-code', 43], ['password', 'New password', 'password', 'new-password', 128]], links: [['login', 'Back to sign-in']], button: 'Save password' },
};

function authentication(mode, initialLogin = '') {
  showTemplate('#auth-template');
  const config = modes[mode];
  $('h1', root).textContent = config.title;
  $('[data-intro]', root).textContent = config.intro;
  const form = $('form', root);
  for (const [name, label, type, autocomplete, maxLength] of config.fields) {
    const wrapper = element('label', label);
    const input = document.createElement('input');
    Object.assign(input, { name, type, autocomplete, maxLength, required: true, spellcheck: false });
    if (name === 'password' && mode !== 'login') input.minLength = 12;
    if (name === 'username') input.pattern = '[A-Za-z0-9][A-Za-z0-9_.\\-]{2,31}';
    if (name === 'login') input.value = initialLogin;
    wrapper.append(input);
    form.append(wrapper);
  }
  form.append(labelIcon(element('button', ''), mode === 'forgot' ? 'send' : 'check', config.button ?? config.title));
  for (const [target, label] of config.links) {
    $('.auth-links', root).append(action(element('button', label, 'quiet'), () => authentication(target, form.elements.login?.value ?? '')));
  }
  submit(form, async data => {
    for (const key of ['login', 'username', 'contact', 'inviteCode', 'code']) {
      if (data[key] !== undefined) data[key] = data[key].trim();
    }
    if (mode === 'setup') {
      const result = await api('/setup', 'POST', data);
      const address = new URL(result.origin);
      const link = element('a', 'Open NetConnect on the local network');
      if (address.protocol !== 'https:') throw new Error('Invalid LAN address.');
      link.href = address.origin;
      form.replaceChildren(element('p', 'The first administrator was created.'), link);
    } else if (mode === 'forgot') {
      const result = await api('/recovery/request', 'POST', data);
      authentication('reset', data.login);
      status(result.message);
    } else if (mode === 'reset') {
      await api('/recovery/reset', 'POST', data);
      authentication('login', data.login);
      status('Password updated. Sign in.');
    } else {
      const result = await api(mode === 'join' ? '/register' : '/session', 'POST', data);
      location.assign(result.user.role === 'admin' ? '/admin' : '/chat');
    }
  });
}

async function profileThumbnail(file) {
  if (file.size > 8 * 1024 * 1024) throw new Error('Choose an image smaller than 8 MB.');
  let image;
  try { image = await createImageBitmap(file); }
  catch { throw new Error('The photo could not be opened. Try a PNG or JPEG.'); }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 96;
    const side = Math.min(image.width, image.height);
    canvas.getContext('2d').drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 96, 96);
    return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
  } finally { image.close(); }
}

function navigation(user) {
  $('#navigation').hidden = false;
  $('#admin-link').hidden = user.role !== 'admin';
  $(`nav a[href="${location.pathname}"]`)?.setAttribute('aria-current', 'page');
  const gear = $('#account-button');
  const dialog = $('#account-dialog');
  const output = $('#account-result');
  const edit = $('#account-edit');
  const recovery = $('#account-recovery');
  const editor = $('#account-editor');
  const contact = $('#account-contact');
  const profileForm = $('#account-profile');
  const photo = profileForm.elements.photo;
  const removePhoto = profileForm.elements.removePhoto;
  const request = $('#verify-request');
  const avatar = $('#account-avatar');
  let profile;
  let pendingProfile;

  function renderProfile(current, image) {
    profile = current;
    $('#account-name').textContent = current.displayName ?? current.username;
    $('#account-username').textContent = `@${current.username}`;
    if (image) {
      avatar.replaceChildren(Object.assign(document.createElement('img'), { src: `data:image/png;base64,${image}`, alt: '' }));
    } else {
      avatar.replaceChildren(labelIcon(element('span', ''), 'user', ''));
    }
  }

  async function loadProfile() {
    try {
      const { profile: current } = await api('/profile');
      renderProfile(current);
      if (current.avatarId) {
        const { avatar: image } = await api(`/profile/avatars/${encodeURIComponent(current.id)}/${encodeURIComponent(current.avatarId)}`);
        if (profile === current) renderProfile(current, image);
      }
    } catch (error) { status(error.message, true, output); }
  }

  function panel(name) {
    const showEditor = name === 'profile';
    const showContact = name === 'recovery';
    editor.hidden = !showEditor;
    contact.hidden = !showContact;
    edit.setAttribute('aria-expanded', String(showEditor));
    recovery.setAttribute('aria-expanded', String(showContact));
    if (!showContact) {
      request.elements.password.value = '';
      $('#verify-code').reset();
    }
  }

  async function showContact() {
    const identity = await api('/contact');
    request.elements.contact.value = identity.contact ?? '';
    $('#contact-status').textContent = identity.verified ? 'Contact verified.' : 'Verify your contact to receive recovery codes.';
  }
  gear.addEventListener('click', () => {
    status('', false, output);
    panel();
    renderProfile(profile ?? user);
    gear.setAttribute('aria-expanded', 'true');
    dialog.showModal();
    pendingProfile = loadProfile();
  });
  action(edit, async () => {
    if (!editor.hidden) { panel(); return; }
    await pendingProfile;
    if (!dialog.open) return;
    profileForm.reset();
    profileForm.elements.displayName.value = profile?.displayName ?? '';
    removePhoto.closest('label').hidden = !profile?.avatarId;
    panel('profile');
    profileForm.elements.displayName.focus();
  }, output);
  action(recovery, async () => {
    if (!contact.hidden) { panel(); return; }
    await showContact();
    if (dialog.open) panel('recovery');
  }, output);
  action($('#logout'), async () => { await api('/session', 'DELETE'); access(); }, output);
  photo.addEventListener('change', () => { if (photo.files.length) removePhoto.checked = false; });
  removePhoto.addEventListener('change', () => { if (removePhoto.checked) photo.value = ''; });
  submit(profileForm, async data => {
    const body = { displayName: data.displayName.trim() || null };
    if (data.photo.size) body.avatar = await profileThumbnail(data.photo);
    else if (data.removePhoto) body.avatar = null;
    const { profile: saved } = await api('/profile', 'PATCH', body);
    if (body.avatar === undefined) {
      profile = saved;
      $('#account-name').textContent = saved.displayName ?? saved.username;
    } else {
      renderProfile(saved, body.avatar);
    }
    photo.value = '';
    removePhoto.checked = false;
    removePhoto.closest('label').hidden = !saved.avatarId;
    status('Profile saved.', false, output);
  }, output);
  submit(request, async data => {
    const result = await api('/contact/verify/request', 'POST', data);
    request.elements.password.value = '';
    status(result.message, false, output);
  }, output);
  submit($('#verify-code'), async data => {
    await api('/contact/verify', 'POST', { code: data.code.trim() });
    $('#verify-code').reset();
    await showContact();
    status('Contact verified.', false, output);
  }, output);
  dialog.addEventListener('close', () => {
    gear.setAttribute('aria-expanded', 'false');
    profileForm.reset();
    panel();
  });
}

const dateLabel = time => new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(time);
const timeLabel = time => new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit' }).format(time);

function serverDashboard() {
  const form = $('#server-port');
  const portField = form.elements.port;
  const save = $('button', form);
  const test = $('#internet-test');
  const health = $('#server-health-state');
  const lastUpdate = $('#server-health-updated');
  const output = $('#server-port-result');
  const chart = performanceChart($('#performance-chart'), $('#chart-sample'));
  const format = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
  const quantity = (value, unit) => value === null ? '—' : `${format.format(value)} ${unit}`;
  const gib = bytes => quantity(bytes / 1024 ** 3, 'GiB');
  const mib = bytes => quantity(bytes / 1024 ** 2, 'MiB');
  let refreshing = false;
  let portEdited = false;
  let savingPort = false;
  let revision = 0;
  let sampleAt = 0;

  function showListener(listener) {
    const address = `https://${listener.address}:${listener.port}`;
    $('#server-address').textContent = address;
    if (!portEdited) portField.value = listener.savedPort;
    $('#server-port-note').textContent = listener.restartRequired
      ? `Port ${listener.savedPort} is pending restart. Allow the port in the server firewall if needed, then open https://${listener.address}:${listener.savedPort}.`
      : 'Changes apply after restart. Update the address in the browser and mobile app.';
  }

  function showInternet(internet) {
    if (!internet || internet.checkedAt < sampleAt) return;
    sampleAt = internet.checkedAt;
    $('#metric-latency').textContent = quantity(internet.latencyMs, 'ms');
    $('#metric-download').textContent = quantity(internet.downloadMbps, 'Mbps');
    $('#metric-upload').textContent = quantity(internet.uploadMbps, 'Mbps');
    const limit = Math.max(1, internet.downloadMbps ?? 0, internet.uploadMbps ?? 0);
    for (const [key, value] of [['download', internet.downloadMbps], ['upload', internet.uploadMbps]]) {
      const bar = $(`#${key}-bar`);
      bar.max = limit;
      bar.value = value ?? 0;
    }
    $('#internet-updated').textContent = internet.reachable
      ? `Tested ${dateLabel(sampleAt)}${internet.downloadMbps === null || internet.uploadMbps === null ? ' · Partial results available' : ''}`
      : `The server could not reach the test service · ${dateLabel(sampleAt)}`;
  }

  async function refresh() {
    if (refreshing || document.hidden || !$('#performance-chart').isConnected || $('[data-panel="overview"]').hidden) return;
    refreshing = true;
    const read = revision;
    try {
      const info = await api('/admin/server');
      const hours = Math.floor(info.uptimeSeconds / 3600);
      const minutes = Math.floor(info.uptimeSeconds % 3600 / 60);
      const uptime = hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : hours > 0 ? `${hours}h ${minutes}m` : minutes > 0 ? `${minutes}m` : `${info.uptimeSeconds}s`;
      const ramPercent = info.memoryTotalBytes > 0 ? info.memoryUsedBytes / info.memoryTotalBytes * 100 : null;
      const metrics = {
        cpu: quantity(info.cpuPercent, '%'), cores: `${info.logicalCores} logical cores`,
        ram: quantity(ramPercent, '%'), 'ram-detail': `${gib(info.memoryUsedBytes)} / ${gib(info.memoryTotalBytes)}`,
        process: `${mib(info.processMemoryBytes)} RAM NetConnect`, uptime,
        db: quantity(info.databaseMs, 'ms'), loop: quantity(info.eventLoopDelayMs, 'ms'),
        sockets: info.sockets, calls: `${info.calls} call sessions`,
      };
      for (const [key, value] of Object.entries(metrics)) $(`#metric-${key}`).textContent = value;
      chart(info.checkedAt, info.recent ?? []);
      health.textContent = info.databaseMs === null ? 'Database unavailable' : 'Operational';
      health.dataset.state = info.databaseMs === null ? 'issue' : 'online';
      lastUpdate.textContent = `Updated ${timeLabel(info.checkedAt)}`;
      if (revision === read && !savingPort) {
        save.disabled = false;
        showListener(info.listener);
      }
      if (!test.disabled) showInternet(info.internet);
    } catch (error) {
      chart(Date.now(), []);
      health.textContent = 'Status unavailable';
      health.dataset.state = 'issue';
      lastUpdate.textContent = error.message;
    } finally { refreshing = false; }
  }

  portField.addEventListener('input', () => { portEdited = true; });
  submit(form, async data => {
    savingPort = true;
    revision++;
    try {
      const listener = await api('/admin/server/port', 'PUT', { port: Number(data.port) });
      portEdited = portField.value !== data.port;
      showListener(listener);
      status(listener.restartRequired ? 'Port saved. Restart the server PC process to apply it.' : 'The saved port is already active.', false, output);
    } finally { savingPort = false; }
  }, output);
  test.addEventListener('click', async () => {
    test.disabled = true;
    $('#internet-updated').textContent = 'Testing from the server PC…';
    try {
      const { internet } = await api('/admin/server/internet-test', 'POST', undefined, 26000);
      showInternet(internet);
    } catch (error) {
      $('#internet-updated').textContent = error.message;
    } finally { test.disabled = false; }
  });
  void refresh();
  setInterval(refresh, 1500);
  function togglePolling() {
    if (document.hidden || $('[data-panel="overview"]').hidden) chart(Date.now(), []);
    else void refresh();
  }
  document.addEventListener('visibilitychange', togglePolling);
  return togglePolling;
}

async function dashboard() {
  showTemplate('#admin-template');
  const refreshServer = serverDashboard();
  const titles = { overview: 'Server overview', configuration: 'Server configuration', access: 'Invitations and members', hours: 'Working hours', statistics: 'User statistics' };
  let statsPending = false;
  async function statistics() {
    if (statsPending || document.hidden || $('[data-panel="statistics"]').hidden) return;
    statsPending = true;
    try {
      const entries = await api('/admin/statistics');
      for (const [key, count] of Object.entries(entries)) $(`[data-user-stat="${key}"]`).textContent = count;
      status('', false, $('#statistics-state'));
    } catch (error) { status(error.message, true, $('#statistics-state')); }
    finally { statsPending = false; }
  }
  function showPanel() {
    const requested = location.hash.slice(1);
    const panel = Object.hasOwn(titles, requested) ? requested : 'overview';
    $('#admin-title').textContent = titles[panel];
    for (const section of root.querySelectorAll('[data-panel]')) section.hidden = section.dataset.panel !== panel;
    for (const link of root.querySelectorAll('.admin-sidebar a')) link.setAttribute('aria-current', link.hash === `#${panel}` ? 'page' : 'false');
    void refreshServer();
    void statistics();
  }
  window.addEventListener('hashchange', showPanel);
  setInterval(statistics, 5000);
  showPanel();
  const form = $('#hours');
  for (const [day, text] of ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].entries()) {
    const label = element('label', '');
    const input = Object.assign(document.createElement('input'), { type: 'checkbox', name: 'day', value: day });
    label.append(input, text);
    $('.days').append(label);
  }
  async function loadInvites() {
    const { invites } = await api('/admin/invites');
    const labels = { active: 'Active', used: 'Used', revoked: 'Revoked', expired: 'Expired' };
    $('#invites').replaceChildren(...invites.map(invite => {
      const row = element('li', '', 'toolbar');
      const text = element('div', '');
      text.append(element('strong', labels[invite.status]), element('p', invite.usedBy ?? dateLabel(invite.expiresAt), 'muted'));
      row.append(text);
      if (invite.status === 'active') row.append(action(labelIcon(element('button', '', 'quiet'), 'x', 'Revoke invitation'), async () => {
        await api(`/admin/invites/${encodeURIComponent(invite.id)}`, 'DELETE');
        if ($('#invite-secret').dataset.id === invite.id) $('#invite-secret').hidden = true;
        await loadInvites();
      }));
      return row;
    }));
    if (!invites.length) $('#invites').append(element('li', 'No invitations yet.', 'muted'));
  }
  async function loadMembers() {
    const { members } = await api('/admin/members');
    $('#members').replaceChildren(...members.map(member => {
      const row = element('li', '', 'toolbar');
      const identity = element('div', '');
      identity.append(element('strong', member.displayName ?? member.username), element('p', member.role === 'admin' ? 'Admin' : member.disabled ? 'Disabled member' : 'Active member', 'muted'));
      row.append(identity);
      if (member.role === 'member') {
        const controls = element('div', '', 'row-actions');
        controls.append(action(labelIcon(element('button', '', 'quiet'), member.disabled ? 'check' : 'lock', member.disabled ? 'Enable member' : 'Disable member'), async () => {
          await api(`/admin/members/${encodeURIComponent(member.id)}`, 'PATCH', { disabled: !member.disabled });
          $('#member-secret').hidden = true;
          await loadMembers();
        }));
        if (!member.disabled) controls.append(action(labelIcon(element('button', '', 'quiet'), 'key', 'Create recovery code'), async () => {
          const { code } = await api(`/admin/members/${encodeURIComponent(member.id)}/recovery`, 'POST');
          const target = $('#member-secret');
          $('input', target).value = code;
          target.hidden = false;
          $('input', target).select();
        }));
        row.append(controls);
      }
      return row;
    }));
  }
  action($('#invite-create'), async () => {
    const { invite } = await api('/admin/invites', 'POST');
    const secret = $('#invite-secret');
    secret.dataset.id = invite.id;
    $('input', secret).value = invite.code;
    secret.hidden = false;
    await loadInvites();
  });
  action($('#invite-copy'), async () => {
    const input = $('#invite-secret input');
    input.select();
    if (navigator.clipboard) { await navigator.clipboard.writeText(input.value); status('Invitation code copied.'); }
    else status('Invitation code selected.');
  });
  submit(form, async () => {
    await api('/admin/hours', 'PUT', {
      enabled: form.elements.enabled.checked, timezone: form.elements.timezone.value,
      start: form.elements.start.value, end: form.elements.end.value,
      days: [...form.querySelectorAll('[name=day]:checked')].map(input => Number(input.value)),
    });
    status('Working hours saved.');
  });
  await Promise.all([loadInvites(), loadMembers(), api('/admin/hours').then(hours => {
    for (const key of ['timezone', 'start', 'end']) form.elements[key].value = hours[key];
    form.elements.enabled.checked = hours.enabled;
    for (const input of form.querySelectorAll('[name=day]')) input.checked = hours.days.includes(Number(input.value));
  })]);
}

function messageId() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

async function chat(user) {
  showTemplate('#chat-template');
  const layout = $('.chat-grid');
  let contacts = [];
  const readThrough = new Map();
  const history = new Map();
  let peer;
  let draft;
  let busy = false;
  let peerRead = 0;
  let threadRead = 0;
  const composer = $('#composer');
  const field = $('#message');
  const schedule = $('#schedule');
  const socket = typeof window.io === 'function' ? window.io({ transports: ['websocket'], auth: { calls: canCall(), groups: canCall() }, autoConnect: false }) : null;
  const report = (message, error) => status(message, error, notice);
  let group;
  const direct = mountCalls(socket, messageId, () => peer, $, report, () => group?.busy(), () => group?.update());
  group = mountGroupCalls(socket, messageId, () => contacts, direct.busy, report, $, direct.update);
  const search = $('#peer-search');
  const avatarCache = new Map();
  function avatar(profile) {
    const box = labelIcon(element('span', '', 'chat-avatar'), 'user', '');
    box.setAttribute('aria-hidden', 'true');
    if (!profile.avatarId) return box;
    const key = `${encodeURIComponent(profile.id)}/${encodeURIComponent(profile.avatarId)}`;
    if (!avatarCache.has(key)) avatarCache.set(key, api(`/profile/avatars/${key}`).then(result => result.avatar).catch(() => undefined));
    void avatarCache.get(key).then(value => {
      if (value) box.replaceChildren(Object.assign(document.createElement('img'), { src: `data:image/png;base64,${value}`, alt: '' }));
    });
    return box;
  }
  function paintContacts() {
    const filter = search.value.trim().toLowerCase();
    const shown = contacts.filter(item => `${item.displayName ?? ''} ${item.username}`.toLowerCase().includes(filter));
    $('#peers').replaceChildren(...shown.map(item => {
      const row = element('li', '');
      const button = element('button', '', 'peer');
      const identity = element('span', '', 'peer-name');
      identity.append(element('strong', item.displayName ?? item.username));
      if (item.lastMessage) identity.append(element('small', item.lastMessage.text));
      button.append(avatar(item), identity);
      const meta = element('span', '', 'peer-meta');
      if (item.lastMessage) meta.append(element('time', timeLabel(item.lastMessage.createdAt)));
      if (item.unreadCount > 0) {
        const count = element('span', item.unreadCount > 99 ? '99+' : item.unreadCount, 'unread-badge');
        count.setAttribute('aria-label', `${item.unreadCount} unread messages`);
        meta.append(count);
      }
      button.append(meta);
      button.setAttribute('aria-current', String(peer?.id === item.id));
      row.append(action(button, async () => {
        if (busy) return;
        layout.dataset.thread = 'open';
        if (peer?.id === item.id) return;
        peer = item;
        draft = undefined;
        history.clear();
        field.value = '';
        schedule.hidden = true;
        $('#messages').replaceChildren();
        $('#scheduled').replaceChildren();
        $('#peer-title').textContent = item.displayName ?? item.username;
        $('#peer-avatar').replaceChildren(avatar(item));
        $('#peer-avatar').hidden = false;
        $('#chat-back').hidden = false;
        direct.update();
        composer.hidden = false;
        for (const other of $('#peers').querySelectorAll('button')) other.setAttribute('aria-current', String(other === button));
        await thread();
      }));
      return row;
    }));
    if (!shown.length) $('#peers').append(element('li', filter ? 'No matching contacts.' : 'No contacts yet.', 'muted'));
  }
  search.addEventListener('input', paintContacts);
  $('#chat-back').addEventListener('click', () => { delete layout.dataset.thread; });
  async function peers() {
    const read = ++peerRead;
    const data = await api('/chat/peers');
    if (read !== peerRead) return;
    contacts = data.peers;
    const unread = contacts.reduce((total, item) => total + (item.unreadCount ?? 0), 0);
    const nav = $('#navigation a[href="/chat"]');
    nav.querySelector('.unread-badge')?.remove();
    nav.setAttribute('aria-label', unread ? `Chats, ${unread} unread messages` : 'Chat');
    if (unread) nav.append(element('span', unread > 99 ? '99+' : unread, 'unread-badge nav-unread'));
    paintContacts();
  }
  async function thread(older = false) {
    if (!peer) return;
    const read = ++threadRead;
    const selected = peer.id;
    const base = `/chat/with/${encodeURIComponent(selected)}`;
    const query = older && history.size ? `?before=${Math.min(...history.keys())}` : '';
    const [page, queue] = await Promise.all([api(`${base}/messages${query}`), api(`${base}/scheduled`)]);
    if (read !== threadRead || peer.id !== selected) return;
    for (const message of page.messages) history.set(message.id, message);
    if (older || history.size <= page.messages.length) $('#older').hidden = !page.hasMore;
    $('#messages').replaceChildren(...[...history.values()].sort((a, b) => a.id - b.id).map(message => {
      const item = element('li', message.text, message.senderId === user.id ? 'message mine' : 'message');
      item.append(element('time', timeLabel(message.createdAt)));
      return item;
    }));
    if (!older) $('#messages').scrollTop = $('#messages').scrollHeight;
    if (!older && !document.hidden && !direct.busy() && !group.busy() && (!matchMedia('(max-width: 680px)').matches || layout.dataset.thread === 'open')) {
      const lastId = page.messages.findLast(message => message.senderId === selected)?.id;
      if (lastId && lastId > (readThrough.get(selected) ?? 0)) {
        readThrough.set(selected, lastId);
        void api(`${base}/read`, 'PUT', { lastId }).catch(() => {
          if (readThrough.get(selected) === lastId) readThrough.delete(selected);
        });
      }
    }
    $('#scheduled').replaceChildren(...queue.items.map(item => {
      const row = element('li', '', 'toolbar');
      row.append(element('span', `${item.text} · Waiting for working hours`, 'muted'), action(labelIcon(element('button', '', 'quiet'), 'x', 'Cancel scheduled message'), async () => {
        await api(`${base}/scheduled/${encodeURIComponent(item.clientId)}`, 'DELETE');
        await thread();
      }));
      return row;
    }));
  }
  async function send(defer) {
    if (!peer || busy || !field.value.trim()) return;
    const text = field.value.trim();
    if (draft?.text !== text) draft = { clientId: messageId(), text };
    busy = true;
    field.readOnly = true;
    try {
      await api(`/chat/with/${encodeURIComponent(peer.id)}/messages`, 'POST', { ...draft, schedule: defer });
      draft = undefined;
      field.value = '';
      schedule.hidden = true;
      await Promise.all([thread(), peers()]);
    } catch (error) {
      if (error.code === 'OFFICE_CLOSED') schedule.hidden = false;
      throw error;
    } finally { busy = false; field.readOnly = false; }
  }
  action($('#older'), () => thread(true));
  submit(composer, () => send(false));
  action(schedule, () => send(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void thread().catch(error => status(error.message, true)); });
  if (socket) {
    const refresh = () => Promise.all([peers(), thread()]).catch(error => status(error.message, true));
    socket.on('connect', refresh);
    socket.on('chat:changed', refresh);
    socket.on('profile:changed', refresh);
    socket.on('connect_error', error => { if (error.data?.code === 'SESSION_EXPIRED') access(); });
    socket.on('disconnect', reason => { if (reason === 'io server disconnect') access(); });
    socket.connect();
  }
  await peers();
}

async function start() {
  const path = location.pathname;
  if (path === '/setup') { authentication('setup'); return; }
  if (path === '/') {
    try {
      const { user } = await api('/session');
      location.replace(user.role === 'admin' ? '/admin' : '/chat');
    } catch (error) {
      authentication('login');
      if (error.status !== 401) status(error.message, true);
    }
    return;
  }
  const { user } = await api('/session');
  navigation(user);
  if (path === '/admin') await dashboard();
  else await chat(user);
}

mountIcons(document);
start().catch(error => { root.setAttribute('aria-busy', 'false'); root.replaceChildren(); status(error.message, true); });

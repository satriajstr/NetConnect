const root = document.querySelector('#app');
const $ = (selector, parent = document) => parent.querySelector(selector);
const notice = $('#notice');
const access = () => location.assign('/');

function status(text, error = false, target = notice) {
  target.textContent = text;
  target.hidden = !text;
  target.dataset.error = String(error);
}

async function api(path, method = 'GET', body) {
  let response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method, credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { 'X-NetConnect-Client': 'web', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('Server tidak bisa dihubungi. Periksa jaringan dan coba lagi.');
  }
  const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && ['/chat', '/admin'].includes(location.pathname)) access();
    throw Object.assign(new Error(data.message ?? 'Server gagal memproses permintaan.'), { code: data.code, status: response.status });
  }
  return data;
}

function showTemplate(id) {
  root.replaceChildren($(id).content.cloneNode(true));
  root.setAttribute('aria-busy', 'false');
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function action(button, run) {
  button.type = 'button';
  button.addEventListener('click', () => perform(button, run));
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
  ['contact', 'Email atau nomor HP', 'text', 'email', 254],
  ['password', 'Kata sandi', 'password', 'new-password', 128],
];
const loginField = ['login', 'Username, email, atau nomor HP', 'text', 'username', 254];
const modes = {
  login: { title: 'Masuk', intro: 'Masuk ke NetConnect di jaringan lokal.', fields: [loginField, ['password', 'Kata sandi', 'password', 'current-password', 128]], links: [['join', 'Gabung dengan kode'], ['forgot', 'Lupa kata sandi?']] },
  setup: { title: 'Siapkan admin pertama', intro: 'Masukkan kode setup yang tampil di terminal PC server.', fields: [['code', 'Kode setup', 'text', 'off', 43], ...credentials], links: [], button: 'Buat admin' },
  join: { title: 'Gabung dengan undangan', intro: 'Minta kode satu kali pakai dari admin.', fields: [['inviteCode', 'Kode undangan', 'text', 'off', 43], ...credentials], links: [['login', 'Kembali ke login']], button: 'Gabung' },
  forgot: { title: 'Lupa kata sandi', intro: 'Minta OTP atau gunakan kode pemulihan dari admin.', fields: [loginField], links: [['reset', 'Saya punya kode'], ['login', 'Kembali ke login']], button: 'Minta kode' },
  reset: { title: 'Buat kata sandi baru', intro: 'Masukkan OTP email, SMS, atau kode pemulihan dari admin.', fields: [loginField, ['code', 'Kode pemulihan', 'text', 'one-time-code', 43], ['password', 'Kata sandi baru', 'password', 'new-password', 128]], links: [['login', 'Kembali ke login']], button: 'Simpan kata sandi' },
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
  form.append(element('button', config.button ?? config.title));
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
      const link = element('a', 'Buka NetConnect di alamat LAN');
      if (address.protocol !== 'https:') throw new Error('Alamat LAN tidak valid.');
      link.href = address.origin;
      form.replaceChildren(element('p', 'Admin pertama sudah dibuat.'), link);
    } else if (mode === 'forgot') {
      const result = await api('/recovery/request', 'POST', data);
      authentication('reset', data.login);
      status(result.message);
    } else if (mode === 'reset') {
      await api('/recovery/reset', 'POST', data);
      authentication('login', data.login);
      status('Kata sandi sudah diperbarui. Silakan masuk.');
    } else {
      const result = await api(mode === 'join' ? '/register' : '/session', 'POST', data);
      location.assign(result.user.role === 'admin' ? '/admin' : '/chat');
    }
  });
}

function navigation(user) {
  $('#navigation').hidden = false;
  $('#admin-link').hidden = user.role !== 'admin';
  action($('#logout'), async () => { await api('/session', 'DELETE'); access(); });
  const dialog = $('#account-dialog');
  const output = $('#contact-result');
  const request = $('#verify-request');
  async function showContact() {
    const identity = await api('/contact');
    request.elements.contact.value = identity.contact ?? '';
    $('#contact-status').textContent = identity.verified ? 'Kontak sudah terverifikasi.' : 'Verifikasi kontak untuk menerima kode pemulihan.';
  }
  action($('#account-button'), async () => { await showContact(); status('', false, output); dialog.showModal(); });
  submit(request, async data => {
    const result = await api('/contact/verify/request', 'POST', data);
    request.elements.password.value = '';
    status(result.message, false, output);
  }, output);
  submit($('#verify-code'), async data => {
    await api('/contact/verify', 'POST', { code: data.code.trim() });
    $('#verify-code').reset();
    await showContact();
    status('Kontak terverifikasi.', false, output);
  }, output);
  dialog.addEventListener('close', () => { request.elements.password.value = ''; $('#verify-code').reset(); });
}

const dateLabel = time => new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' }).format(time);
const timeLabel = time => new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit' }).format(time);

async function dashboard() {
  showTemplate('#admin-template');
  const form = $('#hours');
  for (const [day, text] of ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'].entries()) {
    const label = element('label', '');
    const input = Object.assign(document.createElement('input'), { type: 'checkbox', name: 'day', value: day });
    label.append(input, text);
    $('.days').append(label);
  }
  async function loadInvites() {
    const { invites } = await api('/admin/invites');
    const labels = { active: 'Aktif', used: 'Terpakai', revoked: 'Dicabut', expired: 'Kedaluwarsa' };
    $('#invites').replaceChildren(...invites.map(invite => {
      const row = element('li', '', 'toolbar');
      const text = element('div', '');
      text.append(element('strong', labels[invite.status]), element('p', invite.usedBy ?? dateLabel(invite.expiresAt), 'muted'));
      row.append(text);
      if (invite.status === 'active') row.append(action(element('button', 'Cabut', 'quiet'), async () => {
        await api(`/admin/invites/${encodeURIComponent(invite.id)}`, 'DELETE');
        if ($('#invite-secret').dataset.id === invite.id) $('#invite-secret').hidden = true;
        await loadInvites();
      }));
      return row;
    }));
    if (!invites.length) $('#invites').append(element('li', 'Belum ada undangan.', 'muted'));
  }
  async function loadMembers() {
    const { members } = await api('/admin/members');
    $('#members').replaceChildren(...members.map(member => {
      const row = element('li', '', 'toolbar');
      const identity = element('div', '');
      identity.append(element('strong', member.displayName ?? member.username), element('p', member.role === 'admin' ? 'Admin' : member.disabled ? 'Anggota nonaktif' : 'Anggota aktif', 'muted'));
      row.append(identity);
      if (member.role === 'member') {
        const controls = element('div', '', 'row-actions');
        controls.append(action(element('button', member.disabled ? 'Aktifkan' : 'Nonaktifkan', 'quiet'), async () => {
          await api(`/admin/members/${encodeURIComponent(member.id)}`, 'PATCH', { disabled: !member.disabled });
          $('#member-secret').hidden = true;
          await loadMembers();
        }));
        if (!member.disabled) controls.append(action(element('button', 'Kode pemulihan', 'quiet'), async () => {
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
    if (navigator.clipboard) { await navigator.clipboard.writeText(input.value); status('Kode undangan disalin.'); }
    else status('Kode dipilih. Salin dari kolom undangan.');
  });
  submit(form, async () => {
    await api('/admin/hours', 'PUT', {
      enabled: form.elements.enabled.checked, timezone: form.elements.timezone.value,
      start: form.elements.start.value, end: form.elements.end.value,
      days: [...form.querySelectorAll('[name=day]:checked')].map(input => Number(input.value)),
    });
    status('Jadwal kerja disimpan.');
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
  const history = new Map();
  let peer;
  let draft;
  let busy = false;
  let peerRead = 0;
  let threadRead = 0;
  const composer = $('#composer');
  const field = $('#message');
  const schedule = $('#schedule');
  async function peers() {
    const read = ++peerRead;
    const data = await api('/chat/peers');
    if (read !== peerRead) return;
    $('#peers').replaceChildren(...data.peers.map(item => {
      const row = element('li', '');
      const button = element('button', item.displayName ?? item.username, 'peer');
      if (item.lastMessage) button.append(element('small', `${timeLabel(item.lastMessage.createdAt)} · ${item.lastMessage.text}`));
      button.setAttribute('aria-current', String(peer?.id === item.id));
      row.append(action(button, async () => {
        if (busy || peer?.id === item.id) return;
        peer = item;
        draft = undefined;
        history.clear();
        field.value = '';
        schedule.hidden = true;
        $('#messages').replaceChildren();
        $('#scheduled').replaceChildren();
        $('#peer-title').textContent = item.displayName ?? item.username;
        composer.hidden = false;
        for (const other of $('#peers').querySelectorAll('button')) other.setAttribute('aria-current', String(other === button));
        await thread();
      }));
      return row;
    }));
    if (!data.peers.length) $('#peers').append(element('li', 'Belum ada kontak.', 'muted'));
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
    $('#scheduled').replaceChildren(...queue.items.map(item => {
      const row = element('li', '', 'toolbar');
      row.append(element('span', `${item.text} · Menunggu jam kerja`, 'muted'), action(element('button', 'Batalkan', 'quiet'), async () => {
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
  await peers();
  if (typeof window.io === 'function') {
    const socket = window.io({ transports: ['websocket'] });
    const refresh = () => Promise.all([peers(), thread()]).catch(error => status(error.message, true));
    socket.on('connect', refresh);
    socket.on('chat:changed', refresh);
    socket.on('profile:changed', refresh);
    socket.on('connect_error', error => { if (error.data?.code === 'SESSION_EXPIRED') access(); });
    socket.on('disconnect', reason => { if (reason === 'io server disconnect') access(); });
  }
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

start().catch(error => { root.setAttribute('aria-busy', 'false'); root.replaceChildren(); status(error.message, true); });

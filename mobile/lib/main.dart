import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'call_controller.dart';
import 'call_page.dart';
import 'chat_models.dart';
import 'chat_page.dart';
import 'netconnect_theme.dart';
import 'network_status.dart';
import 'profile_avatar.dart';
import 'profile_page.dart';
import 'recovery_dialog.dart';
import 'session.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const NetConnectApp());
}

class NetConnectApp extends StatefulWidget {
  const NetConnectApp({super.key});

  @override
  State<NetConnectApp> createState() => _NetConnectAppState();
}

class _NetConnectAppState extends State<NetConnectApp> {
  final session = SessionController();
  final _messenger = GlobalKey<ScaffoldMessengerState>();
  late final _calls = CallController(session, showMessage: _showCallMessage);
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(
      onHide: () => _calls.setForeground(false),
      onShow: () => _calls.setForeground(true),
    );
    unawaited(session.restore());
  }

  void _showCallMessage(String message) {
    _messenger.currentState
      ?..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _calls.dispose();
    session.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'NetConnect',
      scaffoldMessengerKey: _messenger,
      theme: netConnectTheme(),
      home: ListenableBuilder(
        listenable: _calls,
        child: ListenableBuilder(
          listenable: session,
          builder: (context, _) {
            if (session.restoring) {
              return const Scaffold(
                body: Center(child: CircularProgressIndicator()),
              );
            }
            return session.account == null
                ? SignInPage(session: session)
                : ConnectionPage(session: session, calls: _calls);
          },
        ),
        builder: (context, child) {
          final call = _calls.current;
          return PopScope(
            canPop: call == null,
            child: Stack(
              fit: StackFit.expand,
              children: [
                ExcludeFocus(
                  excluding: call != null,
                  child: Offstage(offstage: call != null, child: child),
                ),
                if (call != null)
                  CallPage(
                    key: ValueKey(call.id),
                    call: call,
                    controller: _calls,
                    session: session,
                  ),
              ],
            ),
          );
        },
      ),
    );
  }
}

class SignInPage extends StatefulWidget {
  const SignInPage({required this.session, super.key});

  final SessionController session;

  @override
  State<SignInPage> createState() => _SignInPageState();
}

class _SignInPageState extends State<SignInPage> {
  var form = GlobalKey<FormState>();
  late final server = TextEditingController(
    text:
        widget.session.lastServer ??
        const String.fromEnvironment('NETCONNECT_SERVER'),
  );
  final username = TextEditingController();
  final login = TextEditingController();
  final contact = TextEditingController();
  final inviteCode = TextEditingController();
  final password = TextEditingController();
  bool hidePassword = true;
  bool registering = false;

  @override
  void dispose() {
    server.dispose();
    username.dispose();
    login.dispose();
    contact.dispose();
    inviteCode.dispose();
    password.dispose();
    super.dispose();
  }

  void submit() {
    if (widget.session.busy || !form.currentState!.validate()) return;
    FocusScope.of(context).unfocus();
    unawaited(
      registering
          ? widget.session.register(
              server.text,
              username.text.trim(),
              contact.text.trim(),
              password.text,
              inviteCode.text.trim(),
            )
          : widget.session.signIn(
              server.text,
              login.text.trim(),
              password.text,
            ),
    );
  }

  void _switchMode() {
    FocusScope.of(context).unfocus();
    setState(() {
      registering = !registering;
      hidePassword = true;
      password.clear();
      widget.session.message = null;
      form = GlobalKey<FormState>();
    });
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final busy = widget.session.busy;
    return Scaffold(
      body: PastelBackground(
        child: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(24),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 420),
                child: Form(
                  key: form,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Align(
                        alignment: Alignment.centerLeft,
                        child: DecoratedBox(
                          decoration: BoxDecoration(
                            color: theme.colorScheme.primaryContainer,
                            borderRadius: BorderRadius.circular(20),
                          ),
                          child: Padding(
                            padding: const EdgeInsets.all(14),
                            child: Icon(
                              Icons.hub_outlined,
                              color: theme.colorScheme.primary,
                              size: 34,
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 18),
                      Text(
                        registering ? 'Gabung dengan undangan' : 'NetConnect',
                        style: theme.textTheme.headlineLarge?.copyWith(
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(height: 8),
                      Text(
                        registering
                            ? 'Gunakan kode dari admin server NetConnect.'
                            : 'Masuk ke server NetConnect.',
                      ),
                      const SizedBox(height: 32),
                      TextFormField(
                        controller: server,
                        enabled: !busy,
                        keyboardType: TextInputType.url,
                        textInputAction: TextInputAction.next,
                        autocorrect: false,
                        decoration: const InputDecoration(
                          labelText: 'Alamat server',
                          hintText: 'https://192.168.1.10:3443',
                        ),
                        validator: (value) => parseServer(value ?? '') == null
                            ? 'Masukkan alamat server HTTPS yang valid.'
                            : null,
                      ),
                      const SizedBox(height: 14),
                      TextFormField(
                        controller: registering ? username : login,
                        enabled: !busy,
                        autocorrect: false,
                        keyboardType: registering
                            ? TextInputType.text
                            : TextInputType.emailAddress,
                        autofillHints: const [AutofillHints.username],
                        textInputAction: TextInputAction.next,
                        decoration: InputDecoration(
                          labelText: registering
                              ? 'Username'
                              : 'Username, email, atau nomor HP',
                        ),
                        validator: (value) {
                          final entered = (value ?? '').trim();
                          if (!registering) {
                            return entered.isEmpty
                                ? 'Masukkan username, email, atau nomor HP.'
                                : null;
                          }
                          return RegExp(
                                r'^[a-z0-9][a-z0-9_.-]{2,31}$',
                                caseSensitive: false,
                              ).hasMatch(entered)
                              ? null
                              : 'Gunakan 3–32 karakter huruf, angka, titik, _ atau -.';
                        },
                      ),
                      if (registering) ...[
                        const SizedBox(height: 14),
                        TextFormField(
                          controller: inviteCode,
                          enabled: !busy,
                          autocorrect: false,
                          decoration: const InputDecoration(
                            labelText: 'Kode undangan',
                          ),
                          validator: (value) =>
                              (value ?? '').trim().length == 43
                              ? null
                              : 'Masukkan kode undangan dari admin.',
                        ),
                        const SizedBox(height: 14),
                        TextFormField(
                          controller: contact,
                          enabled: !busy,
                          autocorrect: false,
                          keyboardType: TextInputType.emailAddress,
                          textInputAction: TextInputAction.next,
                          decoration: const InputDecoration(
                            labelText: 'Email atau nomor HP',
                          ),
                          validator: (value) => (value ?? '').trim().isEmpty
                              ? 'Isi email atau nomor HP.'
                              : null,
                        ),
                      ],
                      const SizedBox(height: 14),
                      TextFormField(
                        controller: password,
                        enabled: !busy,
                        obscureText: hidePassword,
                        autocorrect: false,
                        enableSuggestions: false,
                        autofillHints: [
                          registering
                              ? AutofillHints.newPassword
                              : AutofillHints.password,
                        ],
                        textInputAction: TextInputAction.go,
                        onFieldSubmitted: (_) => submit(),
                        decoration: InputDecoration(
                          labelText: 'Kata sandi',
                          suffixIcon: IconButton(
                            tooltip: hidePassword
                                ? 'Tampilkan kata sandi'
                                : 'Sembunyikan kata sandi',
                            onPressed: () =>
                                setState(() => hidePassword = !hidePassword),
                            icon: Icon(
                              hidePassword
                                  ? Icons.visibility
                                  : Icons.visibility_off,
                            ),
                          ),
                        ),
                        validator: (value) {
                          final length = value?.length ?? 0;
                          if (length == 0) return 'Masukkan kata sandi.';
                          if (registering && (length < 12 || length > 128)) {
                            return 'Gunakan 12–128 karakter.';
                          }
                          return null;
                        },
                      ),
                      if (widget.session.message case final message?) ...[
                        const SizedBox(height: 14),
                        _StatusMessage(message: message),
                      ],
                      const SizedBox(height: 20),
                      FilledButton(
                        onPressed: busy ? null : submit,
                        child: Text(
                          busy
                              ? 'Menghubungkan…'
                              : registering
                              ? 'Gabung'
                              : 'Masuk',
                        ),
                      ),
                      const SizedBox(height: 6),
                      TextButton(
                        onPressed: busy ? null : _switchMode,
                        child: Text(
                          registering
                              ? 'Sudah punya akun? Masuk'
                              : 'Gabung dengan kode',
                        ),
                      ),
                      if (!registering)
                        TextButton(
                          onPressed: busy
                              ? null
                              : () => showRecovery(
                                  context,
                                  widget.session,
                                  address: server.text,
                                  login: login.text,
                                ),
                          child: const Text('Lupa kata sandi?'),
                        ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class ConnectionPage extends StatefulWidget {
  const ConnectionPage({required this.session, required this.calls, super.key});

  final SessionController session;
  final CallController calls;

  @override
  State<ConnectionPage> createState() => _ConnectionPageState();
}

class _ConnectionPageState extends State<ConnectionPage> {
  List<ChatPeer> _peers = [];
  ChatPeer? _selected;
  UserProfile? _profile;
  bool _editingProfile = false;
  bool _loading = false;
  bool _refreshPending = false;
  bool _loaded = false;
  int _profileRead = 0;
  String? _peersError;
  late LanLink _previousLink;
  late final StreamSubscription<String> _chatChanges;
  late final StreamSubscription<String> _profileChanges;
  late final AppLifecycleListener _lifecycle;

  SessionController get session => widget.session;

  @override
  void initState() {
    super.initState();
    _previousLink = session.link;
    session.addListener(_linkChanged);
    _chatChanges = session.chatChanges.listen((_) => unawaited(_loadPeers()));
    _profileChanges = session.profileChanges.listen((userId) {
      if (_profile?.id == userId) unawaited(_loadProfile());
      unawaited(_loadPeers());
    });
    _lifecycle = AppLifecycleListener(onResume: _reloadOverview);
    _reloadOverview();
  }

  void _linkChanged() {
    final connected =
        _previousLink != LanLink.connected && session.link == LanLink.connected;
    _previousLink = session.link;
    if (connected) _reloadOverview();
  }

  void _reloadOverview() {
    unawaited(_loadPeers());
    unawaited(_loadProfile());
  }

  Future<void> _loadProfile() async {
    if (session.link != LanLink.connected) return;
    final read = ++_profileRead;
    try {
      final profile = await session.loadProfile();
      if (mounted && read == _profileRead) setState(() => _profile = profile);
    } on SessionApiException {
      // Chat and login can still be used with an older LAN server.
    }
  }

  Future<void> _loadPeers() async {
    if (session.link != LanLink.connected) return;
    if (_loading) {
      _refreshPending = true;
      return;
    }
    setState(() {
      _loading = true;
      _peersError = null;
    });
    try {
      final peers = await session.listPeers();
      if (!mounted) return;
      setState(() {
        _peers = peers;
        if (_selected case final selected?) {
          _selected =
              peers.where((peer) => peer.id == selected.id).firstOrNull ??
              selected;
        }
        _loaded = true;
      });
    } on SessionApiException catch (error) {
      if (mounted) setState(() => _peersError = error.message);
    } finally {
      if (mounted) {
        final again = _refreshPending;
        _refreshPending = false;
        setState(() => _loading = false);
        if (again) unawaited(_loadPeers());
      }
    }
  }

  void _closeChat() => setState(() => _selected = null);
  void _closeProfile() => setState(() => _editingProfile = false);

  @override
  void dispose() {
    session.removeListener(_linkChanged);
    _lifecycle.dispose();
    unawaited(_chatChanges.cancel());
    unawaited(_profileChanges.cancel());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final profile = _profile;
    if (_editingProfile && profile != null) {
      return PopScope(
        canPop: false,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop && widget.calls.current == null) _closeProfile();
        },
        child: ProfilePage(
          profile: profile,
          session: session,
          onBack: _closeProfile,
          onSave: (updated) => setState(() {
            _profileRead++;
            _profile = updated;
            _editingProfile = false;
          }),
        ),
      );
    }
    if (_selected case final peer?) {
      return PopScope(
        canPop: false,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop && widget.calls.current == null) _closeChat();
        },
        child: ChatPage(
          session: session,
          calls: widget.calls,
          peer: peer,
          onBack: _closeChat,
        ),
      );
    }
    final theme = Theme.of(context);
    final account = session.account!;
    return Scaffold(
      appBar: AppBar(
        title: const Text('NetConnect'),
        actions: [
          IconButton(
            tooltip: 'Muat ulang akun',
            onPressed: session.link == LanLink.connected && !_loading
                ? _reloadOverview
                : null,
            icon: const Icon(Icons.refresh),
          ),
          IconButton(
            tooltip: 'Keluar',
            onPressed: session.busy ? null : session.signOut,
            icon: const Icon(Icons.logout),
          ),
        ],
      ),
      body: PastelBackground(
        child: SafeArea(
          child: Center(
            heightFactor: 1,
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 520),
              child: ListView(
                padding: const EdgeInsets.all(24),
                children: [
                  Row(
                    children: [
                      ProfileAvatar(
                        radius: 26,
                        profile: profile,
                        session: session,
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              profile?.name ?? account.username,
                              style: theme.textTheme.headlineMedium?.copyWith(
                                fontWeight: FontWeight.w600,
                              ),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                            if (profile?.displayName != null)
                              Text(
                                '@${account.username}',
                                style: theme.textTheme.bodySmall,
                              ),
                          ],
                        ),
                      ),
                      IconButton.filledTonal(
                        tooltip: 'Edit profil',
                        onPressed:
                            profile != null && session.link == LanLink.connected
                            ? () => setState(() => _editingProfile = true)
                            : null,
                        icon: const Icon(Icons.edit_outlined),
                      ),
                    ],
                  ),
                  const SizedBox(height: 24),
                  NetworkStatus(server: account.server, link: session.link),
                  if (session.link == LanLink.disconnected)
                    OutlinedButton(
                      onPressed: session.busy ? null : session.reconnect,
                      child: const Text('Sambungkan kembali'),
                    ),
                  if (session.message case final message?)
                    _StatusMessage(message: message),
                  const SizedBox(height: 20),
                  Text(
                    'Chat',
                    style: theme.textTheme.titleLarge?.copyWith(
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 10),
                  if (_loading && !_loaded) const LinearProgressIndicator(),
                  if (_peersError case final message?)
                    _StatusMessage(message: message),
                  if (_loaded && !_loading && _peers.isEmpty)
                    const ListTile(
                      title: Text('Belum ada akun lain di server ini.'),
                    ),
                  for (final peer in _peers)
                    _PeerTile(
                      key: ValueKey(peer.id),
                      peer: peer,
                      session: session,
                      onTap: () => setState(() => _selected = peer),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _PeerTile extends StatelessWidget {
  const _PeerTile({
    required this.peer,
    required this.session,
    required this.onTap,
    super.key,
  });

  final ChatPeer peer;
  final SessionController session;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final preview = peer.lastMessage;
    final secondary = theme.colorScheme.onSurfaceVariant;
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Card(
        clipBehavior: Clip.antiAlias,
        child: ListTile(
          leading: ProfileAvatar(profile: peer, session: session),
          title: Text(
            peer.name,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontWeight: FontWeight.w600),
          ),
          subtitle: preview == null
              ? null
              : Text(
                  preview.text.replaceAll(RegExp(r'\s+'), ' ').trim(),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: secondary),
                ),
          trailing: preview == null
              ? const Icon(Icons.chevron_right)
              : Text(
                  MaterialLocalizations.of(context).formatTimeOfDay(
                    TimeOfDay.fromDateTime(preview.createdAt),
                    alwaysUse24HourFormat: MediaQuery.alwaysUse24HourFormatOf(
                      context,
                    ),
                  ),
                  style: theme.textTheme.labelSmall?.copyWith(color: secondary),
                ),
          onTap: onTap,
        ),
      ),
    );
  }
}

class _StatusMessage extends StatelessWidget {
  const _StatusMessage({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      liveRegion: true,
      child: Text(
        message,
        style: TextStyle(color: Theme.of(context).colorScheme.error),
      ),
    );
  }
}

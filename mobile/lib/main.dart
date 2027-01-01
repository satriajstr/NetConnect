import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'admin_page.dart';
import 'call_controller.dart';
import 'call_page.dart';
import 'chat_models.dart';
import 'chat_page.dart';
import 'group_call.dart';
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
  final _preferences = const FlutterSecureStorage();
  static const _themeKey = 'netconnect.theme.v1';
  ThemeMode _themeMode = ThemeMode.system;
  bool _themeChanged = false;
  Future<void> _themeWrites = Future.value();
  final _messenger = GlobalKey<ScaffoldMessengerState>();
  late final CallController _calls = CallController(
    session,
    showMessage: _showCallMessage,
    blocked: () => _groups.current != null,
  );
  late final GroupCallController _groups = GroupCallController(
    session,
    () => _calls.current != null,
    _showCallMessage,
  );
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(
      onHide: () {
        _calls.setForeground(false);
        _groups.foreground(false);
      },
      onShow: () {
        _calls.setForeground(true);
        _groups.foreground(true);
      },
    );
    unawaited(session.restore());
    unawaited(_restoreTheme());
  }

  Future<void> _restoreTheme() async {
    try {
      final saved = await _preferences.read(key: _themeKey);
      final mode = ThemeMode.values
          .where((mode) => mode.name == saved)
          .firstOrNull;
      if (mounted && !_themeChanged && mode != null) {
        setState(() => _themeMode = mode);
      }
    } on Exception {
      // Use the system theme if local settings are unavailable.
    }
  }

  void _chooseTheme(ThemeMode mode) {
    _themeChanged = true;
    setState(() => _themeMode = mode);
    _themeWrites = _themeWrites.then((_) async {
      try {
        await _preferences.write(key: _themeKey, value: mode.name);
      } on Exception {
        if (mounted && _themeMode == mode) {
          _showCallMessage('The theme could not be saved on this device.');
        }
      }
    });
  }

  void _showCallMessage(String message) {
    _messenger.currentState
      ?..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _groups.dispose();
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
      darkTheme: netConnectTheme(brightness: Brightness.dark),
      themeMode: _themeMode,
      home: ListenableBuilder(
        listenable: Listenable.merge([_calls, _groups]),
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
                : ConnectionPage(
                    session: session,
                    calls: _calls,
                    groups: _groups,
                    themeMode: _themeMode,
                    onThemeChanged: _chooseTheme,
                  );
          },
        ),
        builder: (context, child) {
          final call = _calls.current;
          final group = _groups.current;
          return PopScope(
            canPop: call == null && group == null,
            child: Stack(
              fit: StackFit.expand,
              children: [
                ExcludeFocus(
                  excluding: call != null || group != null,
                  child: Offstage(
                    offstage: call != null || group != null,
                    child: child,
                  ),
                ),
                if (call != null)
                  CallPage(
                    key: ValueKey(call.id),
                    call: call,
                    controller: _calls,
                    session: session,
                  ),
                if (group != null)
                  GroupCallPage(group, _groups, key: ValueKey(group.id)),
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
                        registering ? 'Join with an invitation' : 'NetConnect',
                        style: theme.textTheme.headlineLarge?.copyWith(
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(height: 8),
                      Text(
                        registering
                            ? 'Use the code from your NetConnect administrator.'
                            : 'Sign in to your NetConnect server.',
                      ),
                      const SizedBox(height: 32),
                      TextFormField(
                        controller: server,
                        enabled: !busy,
                        keyboardType: TextInputType.url,
                        textInputAction: TextInputAction.next,
                        autocorrect: false,
                        decoration: const InputDecoration(
                          labelText: 'Server address',
                          hintText: 'https://192.168.1.10:3443',
                        ),
                        validator: (value) => parseServer(value ?? '') == null
                            ? 'Enter a valid HTTPS server address.'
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
                              : 'Username, email or phone number',
                        ),
                        validator: (value) {
                          final entered = (value ?? '').trim();
                          if (!registering) {
                            return entered.isEmpty
                                ? 'Enter your username, email or phone number.'
                                : null;
                          }
                          return RegExp(
                                r'^[a-z0-9][a-z0-9_.-]{2,31}$',
                                caseSensitive: false,
                              ).hasMatch(entered)
                              ? null
                              : 'Use 3–32 letters, numbers, dots, underscores or hyphens.';
                        },
                      ),
                      if (registering) ...[
                        const SizedBox(height: 14),
                        TextFormField(
                          controller: inviteCode,
                          enabled: !busy,
                          autocorrect: false,
                          decoration: const InputDecoration(
                            labelText: 'Invitation code',
                          ),
                          validator: (value) =>
                              (value ?? '').trim().length == 43 ? null : 'Enter the invitation code from your administrator.',
                        ),
                        const SizedBox(height: 14),
                        TextFormField(
                          controller: contact,
                          enabled: !busy,
                          autocorrect: false,
                          keyboardType: TextInputType.emailAddress,
                          textInputAction: TextInputAction.next,
                          decoration: const InputDecoration(
                            labelText: 'Email or phone number',
                          ),
                          validator: (value) => (value ?? '').trim().isEmpty
                              ? 'Enter an email or phone number.'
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
                          labelText: 'Password',
                          suffixIcon: IconButton(
                            tooltip: hidePassword
                                ? 'Show password'
                                : 'Hide password',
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
                          if (length == 0) return 'Enter a password.';
                          if (registering && (length < 12 || length > 128)) {
                            return 'Use 12–128 characters.';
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
                              ? 'Connecting…'
                              : registering
                              ? 'Join'
                              : 'Sign in',
                        ),
                      ),
                      const SizedBox(height: 6),
                      TextButton(
                        onPressed: busy ? null : _switchMode,
                        child: Text(
                          registering
                              ? 'Already have an account? Sign in'
                              : 'Join with a code',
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
                          child: const Text('Forgot your password?'),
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
  const ConnectionPage({
    required this.session,
    required this.calls,
    required this.groups,
    this.themeMode = ThemeMode.system,
    this.onThemeChanged,
    super.key,
  });

  final SessionController session;
  final CallController calls;
  final GroupCallController groups;
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode>? onThemeChanged;

  @override
  State<ConnectionPage> createState() => _ConnectionPageState();
}

enum _Destination { chat, profile, settings, performance, statistics }

class _ConnectionPageState extends State<ConnectionPage> {
  List<ChatPeer> _peers = [];
  ChatPeer? _selected;
  UserProfile? _profile;
  bool _loading = false;
  bool _refreshPending = false;
  bool _loaded = false;
  bool _serverExpanded = false;
  _Destination _destination = _Destination.chat;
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
    final account = session.account!;
    final destinations = [
      _Destination.chat,
      _Destination.profile,
      _Destination.settings,
      if (session.isAdmin) ...[
        _Destination.performance,
        _Destination.statistics,
      ],
    ];
    final selected = destinations.contains(_destination)
        ? _destination
        : _Destination.chat;
    final colors = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(
        leading: Padding(
          padding: const EdgeInsets.all(11),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(10),
            child: Image.asset('assets/netconnect.png'),
          ),
        ),
        title: Text(switch (selected) {
          _Destination.chat => 'Chats',
          _Destination.profile => 'Profile',
          _Destination.settings => 'Settings',
          _Destination.performance => 'Performance',
          _Destination.statistics => 'Statistics',
        }),
        actions: [
          if (selected == _Destination.chat)
            IconButton(
              tooltip: 'Start a group call',
              onPressed: widget.groups.available && _peers.length >= 2
                  ? _pickGroup
                  : null,
              icon: const Icon(Icons.groups_outlined),
            ),
          IconButton(
            tooltip: 'Server connection',
            onPressed: () => setState(() {
              if (selected == _Destination.settings) {
                _serverExpanded = !_serverExpanded;
              } else {
                _destination = _Destination.settings;
                _serverExpanded = true;
              }
            }),
            icon: Icon(
              Icons.dns_outlined,
              color: session.link == LanLink.disconnected
                  ? colors.error
                  : colors.primary,
            ),
          ),
          PopupMenuButton<String>(
            tooltip: 'More options',
            onSelected: (option) {
              if (option == 'signout') {
                unawaited(session.signOut());
              }
              if (option == 'refresh') {
                _reloadOverview();
              }
            },
            itemBuilder: (context) => [
              if (session.link == LanLink.connected)
                const PopupMenuItem(value: 'refresh', child: Text('Refresh')),
              PopupMenuItem(
                value: 'signout',
                enabled: !session.busy,
                child: const Text('Sign out'),
              ),
            ],
          ),
        ],
      ),
      body: PastelBackground(
        child: SafeArea(
          bottom: false,
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 620),
              child: switch (selected) {
                _Destination.chat => ListView(
                  padding: const EdgeInsets.all(18),
                  children: [
                    if (session.message case final message?)
                      _StatusMessage(message: message),
                    if (_loading && !_loaded) const LinearProgressIndicator(),
                    if (_peersError case final message?)
                      _StatusMessage(message: message),
                    if (_loaded && !_loading && _peers.isEmpty)
                      const ListTile(
                        title: Text('No other accounts on this server yet.'),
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
                _Destination.profile =>
                  profile == null
                      ? Center(
                          child: Text(
                            session.link == LanLink.connected
                                ? 'Profile unavailable. Refresh to try again.'
                                : 'Connect to the server to open your profile.',
                          ),
                        )
                      : ProfilePage(
                          profile: profile,
                          session: session,
                          onSave: (updated) => setState(() {
                            _profileRead++;
                            _profile = updated;
                          }),
                        ),
                _Destination.settings => ListView(
                  padding: const EdgeInsets.all(18),
                  children: [
                    NetworkStatus(
                      server: account.server,
                      link: session.link,
                      expanded: _serverExpanded,
                      onToggle: () =>
                          setState(() => _serverExpanded = !_serverExpanded),
                      onReconnect: session.busy ? null : session.reconnect,
                    ),
                    const SizedBox(height: 12),
                    _accountCard(),
                    const SizedBox(height: 12),
                    if (widget.onThemeChanged != null) ...[
                      Card(
                        child: ListTile(
                          leading: const Icon(Icons.palette_outlined),
                          title: const Text('Theme'),
                          subtitle: Text(_themeLabel(widget.themeMode)),
                          trailing: const Icon(Icons.chevron_right),
                          onTap: _showThemes,
                        ),
                      ),
                      const SizedBox(height: 12),
                    ],
                    Card(
                      child: ListTile(
                        leading: const Icon(Icons.logout_outlined),
                        title: const Text('Sign out'),
                        onTap: session.busy ? null : session.signOut,
                      ),
                    ),
                  ],
                ),
                _Destination.performance => AdminPage(
                  session,
                  key: const ValueKey('performance'),
                  statistics: false,
                ),
                _Destination.statistics => AdminPage(
                  session,
                  key: const ValueKey('statistics'),
                  statistics: true,
                ),
              },
            ),
          ),
        ),
      ),
      bottomNavigationBar: _floatingNavigation(destinations, selected),
    );
  }

  Widget _accountCard() {
    final profile = _profile;
    return Card(
      child: ListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 8),
        leading: ProfileAvatar(radius: 23, profile: profile, session: session),
        title: Text(profile?.name ?? session.account!.username),
        subtitle: profile?.displayName != null
            ? Text('@${session.account!.username}')
            : null,
        trailing: IconButton.filledTonal(
          tooltip: 'Edit profile',
          icon: const Icon(Icons.edit_outlined),
          onPressed: profile != null && session.link == LanLink.connected
              ? () => setState(() => _destination = _Destination.profile)
              : null,
        ),
      ),
    );
  }

  static String _themeLabel(ThemeMode mode) => switch (mode) {
    ThemeMode.system => 'System default',
    ThemeMode.light => 'Light',
    ThemeMode.dark => 'Dark',
  };

  Future<void> _showThemes() async {
    final mode = await showDialog<ThemeMode>(
      context: context,
      builder: (context) => SimpleDialog(
        title: const Text('Theme'),
        children: [
          for (final option in ThemeMode.values)
            ListTile(
              title: Text(_themeLabel(option)),
              selected: widget.themeMode == option,
              trailing: widget.themeMode == option
                  ? const Icon(Icons.check)
                  : null,
              onTap: () => Navigator.pop(context, option),
            ),
        ],
      ),
    );
    if (mounted && mode != null) widget.onThemeChanged?.call(mode);
  }

  Widget _floatingNavigation(
    List<_Destination> destinations,
    _Destination selected,
  ) {
    final colors = Theme.of(context).colorScheme;
    final unread = _peers.fold(0, (total, peer) => total + peer.unreadCount);
    void go(_Destination target) => setState(() => _destination = target);
    return SafeArea(
      top: false,
      minimum: const EdgeInsets.fromLTRB(16, 6, 16, 12),
      child: Center(
        heightFactor: 1,
        child: Material(
          color: Theme.of(context).cardColor,
          elevation: 5,
          shadowColor: colors.primary.withValues(alpha: .23),
          borderRadius: BorderRadius.circular(40),
          child: GestureDetector(
            onHorizontalDragEnd: (details) {
              final velocity = details.primaryVelocity ?? 0;
              if (velocity.abs() < 60) return;
              final index =
                  destinations.indexOf(selected) + (velocity < 0 ? 1 : -1);
              if (index >= 0 && index < destinations.length) {
                go(destinations[index]);
              }
            },
            child: Padding(
              padding: const EdgeInsets.all(5),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  for (final destination in destinations)
                    Builder(
                      builder: (context) {
                        final (label, glyph) = switch (destination) {
                          _Destination.chat => ('Chats', Icons.forum_outlined),
                          _Destination.profile => (
                            'Profile',
                            Icons.person_outline,
                          ),
                          _Destination.settings => (
                            'Settings',
                            Icons.settings_outlined,
                          ),
                          _Destination.performance => (
                            'Performance',
                            Icons.speed_outlined,
                          ),
                          _Destination.statistics => (
                            'Statistics',
                            Icons.bar_chart_outlined,
                          ),
                        };
                        final active = destination == selected;
                        return Semantics(
                          selected: active,
                          child: IconButton(
                            constraints: const BoxConstraints(
                              minWidth: 47,
                              minHeight: 46,
                            ),
                            tooltip:
                                destination == _Destination.chat && unread > 0
                                ? '$label, $unread unread'
                                : label,
                            isSelected: active,
                            onPressed: () => go(destination),
                            style: IconButton.styleFrom(
                              backgroundColor: active
                                  ? colors.primaryContainer
                                  : Colors.transparent,
                              foregroundColor: active
                                  ? colors.primary
                                  : colors.onSurfaceVariant,
                            ),
                            icon: destination == _Destination.chat && unread > 0
                                ? Badge(
                                    label: Text(
                                      unread > 99 ? '99+' : '$unread',
                                    ),
                                    child: Icon(glyph),
                                  )
                                : Icon(glyph),
                          ),
                        );
                      },
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _pickGroup() async {
    final selected = <ChatPeer>{};
    final mode = await showDialog<CallMode>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, change) {
          return AlertDialog(
            title: const Text('Start a group call'),
            content: SizedBox(
              width: 360,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Text('Choose two or three contacts.'),
                  Flexible(
                    child: ListView(
                      shrinkWrap: true,
                      children: [
                        for (final peer in _peers)
                          CheckboxListTile(
                            title: Text(peer.name),
                            value: selected.contains(peer),
                            onChanged:
                                selected.length >= 3 && !selected.contains(peer)
                                ? null
                                : (value) => change(() {
                                    if (value == true) {
                                      selected.add(peer);
                                    } else {
                                      selected.remove(peer);
                                    }
                                  }),
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('Cancel'),
              ),
              IconButton.filledTonal(
                tooltip: 'Voice call',
                onPressed: selected.length >= 2
                    ? () => Navigator.pop(context, CallMode.voice)
                    : null,
                icon: const Icon(Icons.call_outlined),
              ),
              IconButton.filled(
                tooltip: 'Video call',
                onPressed: selected.length >= 2
                    ? () => Navigator.pop(context, CallMode.video)
                    : null,
                icon: const Icon(Icons.videocam_outlined),
              ),
            ],
          );
        },
      ),
    );
    if (mode != null && mounted) widget.groups.start(selected.toList(), mode);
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
              : Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    Text(
                      MaterialLocalizations.of(context).formatTimeOfDay(
                        TimeOfDay.fromDateTime(preview.createdAt),
                        alwaysUse24HourFormat:
                            MediaQuery.alwaysUse24HourFormatOf(context),
                      ),
                      style: theme.textTheme.labelSmall?.copyWith(
                        color: secondary,
                      ),
                    ),
                    if (peer.unreadCount > 0)
                      Semantics(
                        label: '${peer.unreadCount} unread messages',
                        child: Badge(
                          label: Text(
                            peer.unreadCount > 99
                                ? '99+'
                                : '${peer.unreadCount}',
                          ),
                        ),
                      ),
                  ],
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

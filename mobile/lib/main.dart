import 'dart:async';

import 'package:material_ui/material_ui.dart';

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

  @override
  void initState() {
    super.initState();
    unawaited(session.restore());
  }

  @override
  void dispose() {
    session.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'NetConnect',
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xff08796c)),
        inputDecorationTheme: const InputDecorationTheme(
          border: OutlineInputBorder(),
        ),
      ),
      home: ListenableBuilder(
        listenable: session,
        builder: (context, _) {
          if (session.restoring) {
            return const Scaffold(
              body: Center(child: CircularProgressIndicator()),
            );
          }
          return session.account == null
              ? SignInPage(session: session)
              : ConnectionPage(session: session);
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
  final form = GlobalKey<FormState>();
  late final server = TextEditingController(
    text:
        widget.session.lastServer ??
        const String.fromEnvironment('NETCONNECT_SERVER'),
  );
  final username = TextEditingController();
  final password = TextEditingController();
  bool hidePassword = true;

  @override
  void dispose() {
    server.dispose();
    username.dispose();
    password.dispose();
    super.dispose();
  }

  void submit() {
    if (widget.session.busy || !form.currentState!.validate()) return;
    FocusScope.of(context).unfocus();
    unawaited(
      widget.session.signIn(
        server.text,
        username.text.trim().toLowerCase(),
        password.text,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final busy = widget.session.busy;
    return Scaffold(
      body: SafeArea(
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
                      child: Icon(
                        Icons.hub_outlined,
                        color: theme.colorScheme.primary,
                        size: 40,
                      ),
                    ),
                    const SizedBox(height: 12),
                    Text('NetConnect', style: theme.textTheme.headlineLarge),
                    const SizedBox(height: 8),
                    const Text(
                      'Masuk dengan akun yang dibuat di server lokal.',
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
                      controller: username,
                      enabled: !busy,
                      autocorrect: false,
                      autofillHints: const [AutofillHints.username],
                      textInputAction: TextInputAction.next,
                      decoration: const InputDecoration(labelText: 'Username'),
                      validator: (value) => (value ?? '').trim().isEmpty
                          ? 'Masukkan username.'
                          : null,
                    ),
                    const SizedBox(height: 14),
                    TextFormField(
                      controller: password,
                      enabled: !busy,
                      obscureText: hidePassword,
                      autocorrect: false,
                      enableSuggestions: false,
                      autofillHints: const [AutofillHints.password],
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
                      validator: (value) =>
                          (value ?? '').isEmpty ? 'Masukkan kata sandi.' : null,
                    ),
                    if (widget.session.message case final message?) ...[
                      const SizedBox(height: 14),
                      _StatusMessage(message: message),
                    ],
                    const SizedBox(height: 20),
                    FilledButton(
                      onPressed: busy ? null : submit,
                      child: Text(busy ? 'Menghubungkan…' : 'Masuk'),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class ConnectionPage extends StatelessWidget {
  const ConnectionPage({required this.session, super.key});

  final SessionController session;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final account = session.account!;
    final (icon, label) = switch (session.link) {
      LanLink.connected => (Icons.wifi, 'Terhubung'),
      LanLink.connecting => (Icons.sync, 'Menghubungkan…'),
      LanLink.disconnected => (Icons.wifi_off, 'Koneksi terputus'),
    };
    return Scaffold(
      appBar: AppBar(
        title: const Text('NetConnect'),
        actions: [
          IconButton(
            tooltip: 'Keluar',
            onPressed: session.busy ? null : session.signOut,
            icon: const Icon(Icons.logout),
          ),
        ],
      ),
      body: SafeArea(
        child: Center(
          heightFactor: 1,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 520),
            child: ListView(
              shrinkWrap: true,
              padding: const EdgeInsets.all(24),
              children: [
                Text(account.username, style: theme.textTheme.headlineMedium),
                const SizedBox(height: 24),
                Card(
                  child: ListTile(
                    leading: Icon(icon, color: theme.colorScheme.primary),
                    title: Text(label),
                    subtitle: Text(account.server.origin),
                  ),
                ),
                if (session.link == LanLink.disconnected)
                  OutlinedButton(
                    onPressed: session.busy ? null : session.reconnect,
                    child: const Text('Sambungkan kembali'),
                  ),
                if (session.message case final message?)
                  _StatusMessage(message: message),
              ],
            ),
          ),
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

import 'package:material_ui/material_ui.dart';

import 'session.dart';

void showRecovery(
  BuildContext context,
  SessionController session, {
  String? address,
  String login = '',
}) {
  showDialog<void>(
    context: context,
    builder: (context) => _RecoveryDialog(session, address, login),
  );
}

class _RecoveryDialog extends StatefulWidget {
  const _RecoveryDialog(this.session, this.address, this.login);

  final SessionController session;
  final String? address;
  final String login;

  @override
  State<_RecoveryDialog> createState() => _RecoveryDialogState();
}

class _RecoveryDialogState extends State<_RecoveryDialog> {
  late final _identity = TextEditingController(text: widget.login);
  final _password = TextEditingController();
  final _code = TextEditingController();
  bool _busy = false;
  bool _codeEntry = false;
  bool _complete = false;
  bool _error = false;
  String? _message;

  bool get _verify => widget.address == null;

  @override
  void initState() {
    super.initState();
    if (_verify) _load();
  }

  Future<void> _load() => _run(() async {
    final info = await widget.session.recoveryContact();
    if (!mounted) return;
    _identity.text = info.contact ?? '';
    _message = info.verified ? 'Kontak saat ini sudah terverifikasi.' : null;
  });

  Future<void> _run(Future<void> Function() action) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _message = null;
      _error = false;
    });
    try {
      await action();
    } on SessionApiException catch (error) {
      if (mounted) {
        _message = error.message;
        _error = true;
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _request() => _run(() async {
    final identity = _identity.text.trim();
    if (identity.isEmpty) {
      throw const SessionApiException('Isi akun atau kontak terlebih dahulu.');
    }
    if (_verify) {
      if (_password.text.isEmpty) {
        throw const SessionApiException('Masukkan kata sandi saat ini.');
      }
      await widget.session.requestVerification(identity, _password.text);
      if (!mounted) return;
      _password.clear();
      _message = 'Kode verifikasi diminta.';
    } else {
      final message = await widget.session.recover(widget.address!, identity);
      if (!mounted) return;
      _message = message;
    }
    _codeEntry = true;
  });

  Future<void> _submit() => _run(() async {
    final code = _code.text.trim();
    if (code.isEmpty) {
      throw const SessionApiException('Masukkan kode yang kamu terima.');
    }
    if (_verify) {
      await widget.session.verifyRecoveryContact(code);
      if (!mounted) return;
      _message = 'Kontak sudah terverifikasi.';
    } else {
      final message = await widget.session.recover(
        widget.address!,
        _identity.text.trim(),
        code: code,
        password: _password.text,
      );
      if (!mounted) return;
      _message = message;
    }
    _complete = true;
    _code.clear();
    _password.clear();
  });

  @override
  void dispose() {
    _identity.dispose();
    _password.dispose();
    _code.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return AlertDialog(
      title: Text(_verify ? 'Kontak pemulihan' : 'Lupa kata sandi'),
      scrollable: true,
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (!_complete) ...[
            TextField(
              controller: _identity,
              enabled: !_busy && (!_verify || !_codeEntry),
              decoration: InputDecoration(
                labelText: _verify
                    ? 'Email atau nomor HP'
                    : 'Username, email, atau nomor HP',
              ),
            ),
            if (_codeEntry) ...[
              const SizedBox(height: 12),
              TextField(
                controller: _code,
                enabled: !_busy,
                autocorrect: false,
                decoration: const InputDecoration(labelText: 'Kode'),
              ),
            ],
            if (_verify != _codeEntry) ...[
              const SizedBox(height: 12),
              TextField(
                controller: _password,
                enabled: !_busy,
                obscureText: true,
                decoration: InputDecoration(
                  labelText: _verify
                      ? 'Kata sandi saat ini'
                      : 'Kata sandi baru',
                ),
              ),
            ],
          ],
          if (_message case final message?) ...[
            const SizedBox(height: 12),
            Text(
              message,
              style: TextStyle(color: _error ? colors.error : colors.onSurface),
            ),
          ],
          if (!_verify && !_codeEntry && !_complete)
            TextButton(
              onPressed: _busy ? null : () => setState(() => _codeEntry = true),
              child: const Text('Saya sudah punya kode'),
            ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('Tutup'),
        ),
        if (!_complete)
          FilledButton(
            onPressed: _busy
                ? null
                : _codeEntry
                ? _submit
                : _request,
            child: Text(
              _codeEntry ? (_verify ? 'Verifikasi' : 'Simpan') : 'Minta kode',
            ),
          ),
      ],
    );
  }
}

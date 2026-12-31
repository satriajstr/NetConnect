import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;
import 'package:web_socket/io_web_socket.dart';

Uri? parseServer(String value) {
  final uri = Uri.tryParse(value.trim());
  if (uri == null ||
      uri.scheme != 'https' ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty ||
      uri.hasQuery ||
      uri.hasFragment ||
      (uri.path.isNotEmpty && uri.path != '/') ||
      uri.port < 1 ||
      uri.port > 65535) {
    return null;
  }
  return Uri.parse(uri.origin);
}

enum LanLink { connecting, connected, disconnected }

class AccountSession {
  const AccountSession(this.server, this.token, this.username);

  final Uri server;
  final String token;
  final String username;

  factory AccountSession.restore(String stored) {
    final data = jsonDecode(stored) as Map<String, dynamic>;
    final server = parseServer(data['server'] as String);
    if (server == null) throw const FormatException('Alamat sesi tidak valid.');
    return AccountSession(
      server,
      data['token'] as String,
      data['username'] as String,
    );
  }

  String encode() => jsonEncode({
    'server': server.origin,
    'token': token,
    'username': username,
  });
}

class SessionController extends ChangeNotifier {
  final _storage = const FlutterSecureStorage();
  final _network = _SessionNetwork();
  static const _storageKey = 'netconnect.session.v1';
  io.Socket? _socket;

  AccountSession? _account;
  AccountSession? get account => _account;
  String? lastServer;
  String? message;
  bool busy = false;
  bool restoring = true;
  LanLink link = LanLink.disconnected;

  Future<void> restore() async {
    try {
      final stored = await _storage.read(key: _storageKey);
      if (stored != null) {
        final account = AccountSession.restore(stored);
        lastServer = account.server.origin;
        _connect(account);
      }
    } on Object {
      message = 'Sesi tersimpan gagal dibuka. Silakan masuk kembali.';
    } finally {
      restoring = false;
      notifyListeners();
    }
  }

  Future<void> signIn(String address, String username, String password) async {
    final server = parseServer(address);
    if (server == null || busy) return;
    lastServer = server.origin;
    _setBusy(true);
    try {
      final data = await _network.request(
        server,
        'POST',
        body: {'username': username, 'password': password},
      );
      final user = data['user'] as Map<String, dynamic>;
      final account = AccountSession(
        server,
        data['token'] as String,
        user['username'] as String,
      );
      try {
        await _storage.write(key: _storageKey, value: account.encode());
      } on Exception {
        await _network.tryRevoke(account);
        throw const _ServerError('Sesi gagal disimpan di perangkat.');
      }
      _connect(account);
    } on _ServerError catch (error) {
      message = error.message;
    } on TlsException {
      message =
          'Sertifikat server tidak cocok dengan alamat atau CA pada build ini.';
    } on Object {
      message = 'Server gagal dihubungi. Cek Wi-Fi, alamat server, dan izin jaringan lokal.';
    } finally {
      _setBusy(false);
    }
  }

  Future<void> signOut() async {
    final account = _account;
    if (account == null || busy) return;
    _setBusy(true);
    try {
      await _storage.delete(key: _storageKey);
      _clearAccount();
      notifyListeners();
      if (!await _network.tryRevoke(account)) {
        message = 'Sesi dihapus dari perangkat. Server belum bisa dihubungi.';
      }
    } on Exception {
      message = 'Sesi gagal dihapus dari perangkat. Coba keluar lagi.';
    } finally {
      _setBusy(false);
    }
  }

  void reconnect() {
    final account = _account;
    if (account == null || busy) return;
    message = null;
    _connect(account);
  }

  void _connect(AccountSession account) {
    _clearAccount();
    _account = account;
    link = LanLink.connecting;
    final socket = _network.openSocket(account);
    _socket = socket;
    socket.onConnect((_) => _updateLink(socket, LanLink.connected));
    socket.onDisconnect((_) => _updateLink(socket, LanLink.disconnected));
    socket.onConnectError((error) {
      if (_socket != socket) return;
      final data = error is Map ? error['data'] : null;
      if (data is Map && data['code'] == 'SESSION_EXPIRED') {
        unawaited(_expire());
      } else {
        _updateLink(socket, LanLink.disconnected);
      }
    });
    socket.connect();
    notifyListeners();
  }

  Future<void> _expire() async {
    if (busy) return;
    _setBusy(true);
    _clearAccount();
    message = 'Sesi berakhir. Silakan masuk kembali.';
    try {
      await _storage.delete(key: _storageKey);
    } on Exception {
      message =
          'Sesi berakhir dan gagal dihapus. Masuk kembali untuk menggantinya.';
    } finally {
      _setBusy(false);
    }
  }

  void _clearAccount() {
    final socket = _socket;
    _socket = null;
    socket?.dispose();
    _account = null;
    link = LanLink.disconnected;
  }

  void _setBusy(bool value) {
    busy = value;
    if (value) message = null;
    notifyListeners();
  }

  void _updateLink(io.Socket socket, LanLink value) {
    if (_socket != socket) return;
    link = value;
    notifyListeners();
  }

  @override
  void dispose() {
    _clearAccount();
    _network.close();
    super.dispose();
  }
}

class _ServerError implements Exception {
  const _ServerError(this.message);
  final String message;
}

class _SessionNetwork {
  final HttpClient _client = _createClient();
  static const _timeout = Duration(seconds: 6);
  static const _caBase64 = String.fromEnvironment('NETCONNECT_CA_DER_BASE64');

  static HttpClient _createClient() {
    final context = SecurityContext(withTrustedRoots: true);
    if (_caBase64.isNotEmpty) {
      final der = base64Decode(_caBase64);
      if (Platform.isIOS) {
        context.setTrustedCertificatesBytes(der);
      } else {
        final lines = RegExp('.{1,64}')
            .allMatches(_caBase64)
            .map((match) => match.group(0))
            .join('\n');
        final pem =
            '-----BEGIN CERTIFICATE-----\n$lines\n-----END CERTIFICATE-----\n';
        context.setTrustedCertificatesBytes(ascii.encode(pem));
      }
    }
    return HttpClient(context: context)..connectionTimeout = _timeout;
  }

  Future<Map<String, dynamic>> request(
    Uri server,
    String method, {
    String? token,
    Map<String, String>? body,
  }) async {
    final uri = server.replace(path: '/api/v1/session');
    final request = await _client.openUrl(method, uri).timeout(_timeout);
    request.followRedirects = false;
    request.headers.set(HttpHeaders.acceptHeader, 'application/json');
    if (token != null) {
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
    }
    if (body != null) {
      request.headers.contentType = ContentType.json;
      request.write(jsonEncode(body));
    }
    final response = await request.close().timeout(_timeout);
    final text = await response
        .transform(utf8.decoder)
        .join()
        .timeout(_timeout);
    if (response.statusCode == HttpStatus.noContent) return {};
    final data = jsonDecode(text) as Map<String, dynamic>;
    if (response.statusCode != HttpStatus.ok) {
      throw _ServerError(
        data['message'] as String? ?? 'Server gagal memproses permintaan.',
      );
    }
    return data;
  }

  Future<bool> tryRevoke(AccountSession account) async {
    try {
      await request(account.server, 'DELETE', token: account.token);
      return true;
    } on Object {
      return false;
    }
  }

  io.Socket openSocket(AccountSession account) {
    return io.io(
      account.server.origin,
      io.OptionBuilder()
          .setTransports(['websocket'])
          .setAuth({'token': account.token})
          .enableForceNew()
          .disableAutoConnect()
          .setTimeout(_timeout.inMilliseconds)
          .setWebSocketConnector((uri, {protocols, headers}) async {
            final socket = await WebSocket.connect(
              uri.toString(),
              headers: headers,
              protocols: protocols,
              customClient: _client,
            );
            return IOWebSocket.fromWebSocket(socket);
          })
          .build(),
    );
  }

  void close() => _client.close(force: true);
}

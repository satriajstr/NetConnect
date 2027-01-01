import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;
import 'package:web_socket/io_web_socket.dart';

import 'chat_models.dart';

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

bool get supportsCalls =>
    defaultTargetPlatform == TargetPlatform.android ||
    defaultTargetPlatform == TargetPlatform.iOS;

class AccountSession {
  const AccountSession(this.server, this.token, this.username);

  final Uri server;
  final String token;
  final String username;

  factory AccountSession.restore(String stored) {
    final data = jsonDecode(stored) as Map<String, dynamic>;
    final server = parseServer(data['server'] as String);
    if (server == null) {
      throw const FormatException('Invalid saved server address.');
    }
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
  final _chatChanges = StreamController<String>.broadcast();
  final _profileChanges = StreamController<String>.broadcast();
  final _avatars = <String, ({String avatarId, Future<Uint8List?> image})>{};
  final _callEvents = StreamController<Map<String, dynamic>>.broadcast();
  final _groupEvents = StreamController<Map<String, dynamic>>.broadcast();
  static const _storageKey = 'netconnect.session.v1';
  io.Socket? _socket;

  AccountSession? _account;
  AccountSession? get account => _account;
  String? lastServer;
  String? message;
  bool busy = false;
  bool restoring = true;
  LanLink link = LanLink.disconnected;
  bool isAdmin = false;
  Stream<String> get chatChanges => _chatChanges.stream;
  Stream<String> get profileChanges => _profileChanges.stream;
  Stream<Map<String, dynamic>> get callEvents => _callEvents.stream;
  Stream<Map<String, dynamic>> get groupEvents => _groupEvents.stream;

  Future<void> sendCall(
    String type,
    String id, [
    Map<String, Object?> data = const {},
  ]) => _sendSignal('call:command', type, id, data);

  Future<void> sendGroup(
    String type,
    String id, [
    Map<String, Object?> data = const {},
  ]) => _sendSignal('group:command', type, id, data);

  Future<void> _sendSignal(
    String channel,
    String type,
    String id,
    Map<String, Object?> data,
  ) async {
    final socket = _socket;
    if (socket == null || !socket.connected || busy) {
      throw const SessionApiException('The server connection was lost.');
    }
    final dynamic reply;
    try {
      reply = await socket.timeout(5000).emitWithAckAsync(channel, {
        ...data,
        'type': type,
        'id': id,
      });
    } on Object {
      throw const SessionApiException(
        'The server did not respond to the call.',
      );
    }
    if (reply is Map && reply['ok'] == true) return;
    final code = reply is Map ? reply['code'] as String? : null;
    throw SessionApiException(switch (code) {
      'BUSY' => 'An account is already in a call.',
      'UNAVAILABLE' =>
        channel == 'group:command'
            ? 'Open the latest NetConnect on every invited device.'
            : 'The contact is unavailable. Ask them to open NetConnect.',
      'RATE_LIMITED' => 'Too many attempts. Try again shortly.',
      'OFFICE_CLOSED' => 'New calls are available during working hours.',
      'STALE' => 'The call has ended.',
      _ => 'The server could not process the call.',
    }, code: code);
  }

  Future<Map<String, dynamic>> serverPerformance() =>
      _requestAuthenticated('GET', '/api/v1/admin/server');
  Future<Map<String, dynamic>> userStatistics() =>
      _requestAuthenticated('GET', '/api/v1/admin/statistics');
  Future<Map<String, dynamic>> saveServerPort(int port) =>
      _requestAuthenticated(
        'PUT',
        '/api/v1/admin/server/port',
        body: {'port': port},
      );

  Future<void> markRead(ChatPeer peer, int lastId) async {
    try {
      await _requestChat(
        'PUT',
        '/with/${Uri.encodeComponent(peer.id)}/read',
        body: {'lastId': lastId},
      );
    } on SessionApiException catch (error) {
      if (error.status != HttpStatus.notFound) rethrow;
    }
  }

  Future<List<ChatPeer>> listPeers() async {
    final data = await _requestChat('GET', '/peers');
    return (data['peers'] as List<dynamic>)
        .map((peer) => ChatPeer.fromJson(peer as Map<String, dynamic>))
        .toList();
  }

  Future<UserProfile> loadProfile() async {
    final data = await _requestAuthenticated('GET', '/api/v1/profile');
    return UserProfile.fromJson(data['profile'] as Map<String, dynamic>);
  }

  Future<UserProfile> updateProfile(
    String name, {
    required bool replaceAvatar,
    Uint8List? avatar,
  }) async {
    final data = await _requestAuthenticated(
      'PATCH',
      '/api/v1/profile',
      body: {
        'displayName': name.isEmpty ? null : name,
        if (replaceAvatar)
          'avatar': avatar == null ? null : base64Encode(avatar),
      },
    );
    return UserProfile.fromJson(data['profile'] as Map<String, dynamic>);
  }

  Future<Uint8List?> avatarFor(UserProfile profile) {
    final avatarId = profile.avatarId;
    if (avatarId == null) return SynchronousFuture(null);
    final cached = _avatars[profile.id];
    if (cached?.avatarId == avatarId) return cached!.image;
    final image = _loadAvatar(profile.id, avatarId);
    _avatars[profile.id] = (avatarId: avatarId, image: image);
    return image;
  }

  Future<Uint8List?> _loadAvatar(String userId, String avatarId) async {
    try {
      final data = await _requestAuthenticated(
        'GET',
        '/api/v1/profile/avatars/${Uri.encodeComponent(userId)}/${Uri.encodeComponent(avatarId)}',
      );
      return base64Decode(data['avatar'] as String);
    } on Exception {
      if (_avatars[userId]?.avatarId == avatarId) _avatars.remove(userId);
      return null;
    }
  }

  Future<MessagePage> listMessages(
    ChatPeer peer, {
    int? after,
    int? before,
  }) async {
    final data = await _requestChat(
      'GET',
      '/with/${Uri.encodeComponent(peer.id)}/messages',
      query: {
        if (after != null) 'after': after.toString(),
        if (before != null) 'before': before.toString(),
      },
    );
    return MessagePage.fromJson(data);
  }

  Future<ChatMessage?> sendMessage(
    ChatPeer peer,
    String clientId,
    String text, {
    bool schedule = false,
  }) async {
    final data = await _requestChat(
      'POST',
      '/with/${Uri.encodeComponent(peer.id)}/messages',
      body: {
        'clientId': clientId,
        'text': text,
        if (schedule) 'schedule': true,
      },
    );
    final message = data['message'];
    return message is Map<String, dynamic>
        ? ChatMessage.fromJson(message)
        : null;
  }

  Future<List<ScheduledMessage>> listScheduled(ChatPeer peer) async {
    try {
      final data = await _requestChat(
        'GET',
        '/with/${Uri.encodeComponent(peer.id)}/scheduled',
      );
      return (data['items'] as List)
          .map(
            (item) => ScheduledMessage.fromJson(item as Map<String, dynamic>),
          )
          .toList();
    } on SessionApiException catch (error) {
      if (error.status == HttpStatus.notFound) return [];
      rethrow;
    }
  }

  Future<void> cancelScheduled(ChatPeer peer, String id) async {
    await _requestChat(
      'DELETE',
      '/with/${Uri.encodeComponent(peer.id)}/scheduled/${Uri.encodeComponent(id)}',
    );
  }

  Future<Map<String, dynamic>> _requestChat(
    String method,
    String path, {
    Map<String, Object?>? body,
    Map<String, String>? query,
  }) => _requestAuthenticated(
    method,
    '/api/v1/chat$path',
    body: body,
    query: query,
  );

  Future<Map<String, dynamic>> _requestAuthenticated(
    String method,
    String path, {
    Map<String, Object?>? body,
    Map<String, String>? query,
  }) async {
    final account = _account;
    if (account == null || busy) {
      throw const SessionApiException('Sign in again.');
    }
    try {
      return await _network.request(
        account.server,
        method,
        path: path,
        query: query,
        token: account.token,
        body: body,
      );
    } on SessionApiException catch (error) {
      if (error.status == HttpStatus.unauthorized &&
          identical(_account, account)) {
        await _expire();
      }
      rethrow;
    } on Exception {
      throw const SessionApiException(
        'Check your network connection and NetConnect server version.',
      );
    }
  }

  Future<void> restore() async {
    try {
      final stored = await _storage.read(key: _storageKey);
      if (stored != null) {
        final account = AccountSession.restore(stored);
        lastServer = account.server.origin;
        _connect(account);
      }
    } on Object {
      message = 'The saved session could not be restored. Sign in again.';
    } finally {
      restoring = false;
      notifyListeners();
    }
  }

  Future<void> signIn(String address, String login, String password) =>
      _authenticate(address, '/api/v1/session', {
        'username': login,
        'password': password,
      });

  Future<void> register(
    String address,
    String username,
    String contact,
    String password,
    String inviteCode,
  ) => _authenticate(address, '/api/v1/register', {
    'username': username,
    'contact': contact,
    'password': password,
    'inviteCode': inviteCode,
  });

  Future<String> recover(
    String address,
    String login, {
    String? code,
    String? password,
  }) async {
    final server = parseServer(address);
    if (server == null) {
      throw const SessionApiException('Enter a valid HTTPS server address.');
    }
    try {
      final data = await _network.request(
        server,
        'POST',
        path: code == null
            ? '/api/v1/recovery/request'
            : '/api/v1/recovery/reset',
        body: {'login': login, 'code': ?code, 'password': ?password},
      );
      return data['message'] as String? ?? 'Password updated. Sign in again.';
    } on SessionApiException {
      rethrow;
    } on TlsException {
      throw const SessionApiException(
        'The server certificate does not match its address or the configured CA.',
      );
    } on Exception {
      throw const SessionApiException('Check the network and server address.');
    }
  }

  Future<({String? contact, bool verified})> recoveryContact() async {
    final data = await _requestAuthenticated('GET', '/api/v1/contact');
    return (
      contact: data['contact'] as String?,
      verified: data['verified'] == true,
    );
  }

  Future<void> requestVerification(String contact, String password) async {
    await _requestAuthenticated(
      'POST',
      '/api/v1/contact/verify/request',
      body: {'contact': contact, 'password': password},
    );
  }

  Future<void> verifyRecoveryContact(String code) async {
    await _requestAuthenticated(
      'POST',
      '/api/v1/contact/verify',
      body: {'code': code},
    );
  }

  Future<void> _authenticate(
    String address,
    String path,
    Map<String, String> body,
  ) async {
    final server = parseServer(address);
    if (server == null || busy) return;
    lastServer = server.origin;
    _setBusy(true);
    try {
      final data = await _network.request(
        server,
        'POST',
        path: path,
        body: body,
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
        throw const SessionApiException(
          'The session could not be saved on this device.',
        );
      }
      _connect(account);
    } on SessionApiException catch (error) {
      message = error.message;
    } on TlsException {
      message = 'The server certificate does not match its address or the configured CA.';
    } on Object {
      message =
          'Check Wi-Fi, the server address, and local network permission.';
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
        message = 'Signed out on this device. The server could not be reached.';
      }
    } on Exception {
      message = 'The session could not be removed. Sign out again.';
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
    socket.onConnect((_) {
      _updateLink(socket, LanLink.connected);
      unawaited(_loadRole(socket, account));
    });
    socket.onDisconnect((reason) {
      if (_socket != socket) return;
      if (reason == 'io server disconnect') {
        unawaited(_expire());
      } else {
        _updateLink(socket, LanLink.disconnected);
      }
    });
    socket.on('chat:changed', (event) {
      if (_socket != socket || event is! Map) return;
      final peerId = event['peerId'];
      if (peerId is String) _chatChanges.add(peerId);
    });
    socket.on('profile:changed', (event) {
      if (_socket != socket || event is! Map) return;
      final userId = event['userId'];
      if (userId is String) _profileChanges.add(userId);
    });
    socket.on('call:event', (event) {
      if (_socket != socket || event is! Map<String, dynamic>) return;
      _callEvents.add(event);
    });
    socket.on('group:event', (event) {
      if (_socket == socket && event is Map<String, dynamic>) {
        _groupEvents.add(event);
      }
    });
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

  Future<void> _loadRole(io.Socket socket, AccountSession account) async {
    try {
      final data = await _network.request(
        account.server,
        'GET',
        path: '/api/v1/session',
        token: account.token,
      );
      if (_socket != socket) return;
      isAdmin = (data['user'] as Map?)?['role'] == 'admin';
      notifyListeners();
    } on SessionApiException catch (error) {
      if (_socket == socket && error.status == HttpStatus.unauthorized) {
        await _expire();
      }
    } on Exception {
      // A reconnect will refresh the role again.
    }
  }

  Future<void> _expire() async {
    if (busy) return;
    _setBusy(true);
    _clearAccount();
    message = 'Session expired. Sign in again.';
    try {
      await _storage.delete(key: _storageKey);
    } on Exception {
      message = 'Session expired. Sign in to replace the saved session.';
    } finally {
      _setBusy(false);
    }
  }

  void _clearAccount() {
    final socket = _socket;
    _socket = null;
    socket?.dispose();
    _account = null;
    isAdmin = false;
    _avatars.clear();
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
    unawaited(_chatChanges.close());
    unawaited(_profileChanges.close());
    unawaited(_callEvents.close());
    unawaited(_groupEvents.close());
    super.dispose();
  }
}

class SessionApiException implements Exception {
  const SessionApiException(this.message, {this.status, this.code});
  final String message;
  final int? status;
  final String? code;
}

class _SessionNetwork {
  HttpClient? _httpClient;
  HttpClient get _client => _httpClient ??= _createClient();
  static const _timeout = Duration(seconds: 6);
  static const _caBase64 = String.fromEnvironment('NETCONNECT_CA_DER_BASE64');

  static HttpClient _createClient() {
    final context = SecurityContext(withTrustedRoots: true);
    if (_caBase64.isNotEmpty) {
      // Dart 3.14's native loader expects PEM or PKCS#12 on iOS as well.
      final lines = RegExp('.{1,64}')
          .allMatches(_caBase64)
          .map((match) => match.group(0))
          .join('\n');
      final pem =
          '-----BEGIN CERTIFICATE-----\n$lines\n-----END CERTIFICATE-----\n';
      context.setTrustedCertificatesBytes(ascii.encode(pem));
    }
    return HttpClient(context: context)..connectionTimeout = _timeout;
  }

  Future<Map<String, dynamic>> request(
    Uri server,
    String method, {
    String path = '/api/v1/session',
    Map<String, String>? query,
    String? token,
    Map<String, Object?>? body,
  }) async {
    final uri = server.replace(
      path: path,
      queryParameters: query == null || query.isEmpty ? null : query,
    );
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
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw SessionApiException(
        data['message'] as String? ??
            'The server could not process the request.',
        status: response.statusCode,
        code: data['code'] as String?,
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
          .setAuth({
            'token': account.token,
            'calls': supportsCalls,
            'groups': supportsCalls,
          })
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

  void close() => _httpClient?.close(force: true);
}

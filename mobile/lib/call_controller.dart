import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';

import 'chat_models.dart';
import 'session.dart';

enum CallMode { voice, video }

enum CallStage { incoming, outgoing, connecting, connected, reconnecting }

class NetConnectCall {
  NetConnectCall(this.id, this.peer, this.mode, this.stage);

  final String id;
  final ChatPeer peer;
  final CallMode mode;
  CallStage stage;
  bool get video => mode == CallMode.video;

  RTCVideoRenderer? get localVideo => _localVideo;
  RTCVideoRenderer? get remoteVideo => _remoteVideo;
  bool get mediaReady => _mediaReady;
  bool get muted => _muted;
  bool get cameraOn => _cameraOn;
  bool get speaker => _speaker;
  Duration get elapsed => _elapsed.elapsed;

  final _elapsed = Stopwatch();
  RTCPeerConnection? _connection;
  MediaStream? _localStream;
  RTCVideoRenderer? _localVideo;
  RTCVideoRenderer? _remoteVideo;
  bool _mediaReady = false;
  bool _muted = false;
  bool _cameraOn = true;
  bool _speaker = false;
  bool _localDescriptionSent = false;
  bool _remoteDescriptionSet = false;
  final _localIce = <RTCIceCandidate>[];
  final _remoteIce = <RTCIceCandidate>[];
  Future<void> _work = Future.value();
  Timer? _deadline;
  Timer? _clock;

  Future<void> _release() async {
    _connection?.onTrack = null;
    _connection?.onIceCandidate = null;
    _connection?.onConnectionState = null;
    final stream = _localStream;
    await Future.wait([
      if (stream != null)
        () async {
          try {
            await Future.wait(stream.getTracks().map((track) => track.stop()));
          } finally {
            await stream.dispose();
          }
        }(),
      if (_localVideo case final renderer?) renderer.dispose(),
      if (_remoteVideo case final renderer?) renderer.dispose(),
      if (_connection case final connection?) connection.dispose(),
    ]);
  }
}

class CallController extends ChangeNotifier {
  CallController(this._session, {required this.showMessage}) {
    _subscription = _session.callEvents.listen(_onEvent);
    _session.addListener(_onLink);
  }

  final SessionController _session;
  final ValueChanged<String> showMessage;
  late final StreamSubscription<Map<String, dynamic>> _subscription;
  NetConnectCall? _current;
  NetConnectCall? get current => _current;
  bool _foreground = true;
  bool _releasing = false;
  bool _disposed = false;
  bool get canCall =>
      supportsCalls &&
      _foreground &&
      !_releasing &&
      _current == null &&
      !_session.busy &&
      _session.link == LanLink.connected;

  void setForeground(bool value) {
    if (_foreground == value) return;
    _foreground = value;
    if (_current case final call? when !value) {
      _finish(call, sendEnd: true, reason: 'unavailable');
    } else {
      notifyListeners();
    }
  }

  void start(ChatPeer peer, CallMode mode) {
    if (!canCall) return;
    final random = Random.secure();
    final id = base64Url
        .encode(List<int>.generate(16, (_) => random.nextInt(256)))
        .replaceAll('=', '');
    final call = NetConnectCall(id, peer, mode, CallStage.outgoing);
    _current = call;
    notifyListeners();
    _setDeadline(call, const Duration(seconds: 35), 'Panggilan tidak dijawab.');
    _run(
      call,
      () => _session.sendCall('invite', id, {
        'peerId': peer.id,
        'mode': mode.name,
      }),
    );
  }

  void accept() {
    final call = _current;
    if (call == null || call.stage != CallStage.incoming) return;
    _connecting(call);
    _run(call, () async {
      await _session.sendCall('accept', call.id);
      if (_isCurrent(call)) await _prepareMedia(call);
    });
  }

  void hangUp() {
    if (_current case final call?) _finish(call, sendEnd: true);
  }

  void toggleMute() {
    final call = _current;
    if (call == null || !call.mediaReady) return;
    call._muted = !call._muted;
    for (final track in call._localStream!.getAudioTracks()) {
      track.enabled = !call._muted;
    }
    notifyListeners();
  }

  void toggleCamera() {
    final call = _current;
    if (call == null || !call.mediaReady || !call.video) return;
    call._cameraOn = !call._cameraOn;
    for (final track in call._localStream!.getVideoTracks()) {
      track.enabled = call._cameraOn;
    }
    notifyListeners();
  }

  void toggleSpeaker() {
    final call = _current;
    if (call == null || !call.mediaReady) return;
    _run(call, () => _setSpeaker(call, !call._speaker));
  }

  Future<void> _setSpeaker(
    NetConnectCall call,
    bool value, {
    bool reportFailure = true,
  }) async {
    try {
      await Helper.setSpeakerphoneOn(value);
      if (!_isCurrent(call)) return;
      call._speaker = value;
      notifyListeners();
    } on Object {
      if (reportFailure && _isCurrent(call)) {
        showMessage('Output suara tidak bisa diubah.');
      }
    }
  }

  void _onLink() {
    if (_session.link != LanLink.connected && _current != null) {
      _finish(
        _current!,
        notice: 'Panggilan terputus. Koneksi ke server hilang.',
      );
    }
    notifyListeners();
  }

  bool _isCurrent(NetConnectCall call) => identical(_current, call);

  void _onEvent(Map<String, dynamic> data) {
    final id = data['id'];
    if (id is! String) return;
    final type = data['type'];
    if (type == 'incoming') {
      final peer = data['peer'];
      final mode = data['mode'];
      if (peer is! Map<String, dynamic> ||
          peer['id'] is! String ||
          peer['username'] is! String ||
          (mode != 'voice' && mode != 'video')) {
        return;
      }
      if (!canCall) {
        unawaited(_sendEnd(id, 'unavailable'));
        return;
      }
      final call = NetConnectCall(
        id,
        ChatPeer.fromJson(peer),
        CallMode.values.byName(mode as String),
        CallStage.incoming,
      );
      _current = call;
      _setDeadline(
        call,
        const Duration(seconds: 35),
        'Panggilan tidak dijawab.',
      );
      notifyListeners();
      return;
    }

    final call = _current;
    if (call == null || call.id != id) return;
    switch (type) {
      case 'ended':
        _finish(
          call,
          notice: switch (data['reason']) {
            'declined' => 'Panggilan ditolak.',
            'unavailable' =>
              'Perangkat tujuan sedang tidak siap menerima panggilan.',
            'unanswered' => 'Panggilan tidak dijawab.',
            'setup-timeout' ||
            'failed' => 'Koneksi media tidak berhasil dibuat.',
            'disconnected' =>
              'Panggilan terputus. Perangkat lawan kehilangan koneksi.',
            'cancelled' => 'Panggilan dibatalkan.',
            _ => 'Panggilan berakhir.',
          },
        );
      case 'accepted' when call.stage == CallStage.outgoing:
        _connecting(call);
        _run(call, () async {
          await _prepareMedia(call);
          if (!_isCurrent(call)) return;
          await _sendDescription(call, await call._connection!.createOffer());
        });
      case 'offer' || 'answer':
        final sdp = data['sdp'];
        if (sdp is String) {
          _run(
            call,
            () => _receiveDescription(
              call,
              RTCSessionDescription(sdp, type as String),
            ),
          );
        }
      case 'ice':
        final candidate = data['candidate'];
        final mid = data['sdpMid'];
        final index = data['sdpMLineIndex'];
        if (candidate is String &&
            (mid == null || mid is String) &&
            (index == null || index is int)) {
          _run(call, () async {
            final ice = RTCIceCandidate(
              candidate,
              mid as String?,
              index as int?,
            );
            if (call._remoteDescriptionSet) {
              await call._connection!.addCandidate(ice);
            } else {
              call._remoteIce.add(ice);
            }
          });
        }
    }
  }

  void _connecting(NetConnectCall call) {
    call.stage = CallStage.connecting;
    _setDeadline(
      call,
      const Duration(seconds: 40),
      'Media tidak terhubung. Periksa jaringan kedua perangkat.',
    );
    notifyListeners();
  }

  Future<void> _prepareMedia(NetConnectCall call) async {
    try {
      call._localStream = await navigator.mediaDevices.getUserMedia({
        'audio': true,
        'video': call.video
            ? {
                'facingMode': 'user',
                'width': 640,
                'height': 360,
                'frameRate': 24,
              }
            : false,
      });
    } on Object {
      throw SessionApiException(
        call.video
            ? 'Kamera atau mikrofon tidak bisa digunakan. Periksa izin NetConnect.'
            : 'Mikrofon tidak bisa digunakan. Periksa izin NetConnect.',
      );
    }
    if (!_isCurrent(call)) return;

    final connection = await createPeerConnection({
      'iceServers': [],
      'sdpSemantics': 'unified-plan',
    });
    call._connection = connection;
    if (!_isCurrent(call)) return;
    if (call.video) {
      final local = call._localVideo = RTCVideoRenderer();
      final remote = call._remoteVideo = RTCVideoRenderer();
      await Future.wait([local.initialize(), remote.initialize()]);
      if (!_isCurrent(call)) return;
      await local.setSrcObject(stream: call._localStream);
    }

    connection.onTrack = (event) {
      if (event.track.kind == 'video' && event.streams.isNotEmpty) {
        _run(call, () async {
          await call._remoteVideo?.setSrcObject(
            stream: event.streams.first,
            trackId: event.track.id,
          );
        });
      }
    };
    connection.onIceCandidate = (candidate) {
      if (!_isCurrent(call) || candidate.candidate?.isNotEmpty != true) return;
      if (call._localDescriptionSent) {
        _run(call, () => _sendCandidate(call, candidate));
      } else {
        call._localIce.add(candidate);
      }
    };
    connection.onConnectionState = (state) => _onMediaState(call, state);
    final stream = call._localStream!;
    for (final track in stream.getTracks()) {
      if (!_isCurrent(call)) return;
      await connection.addTrack(track, stream);
    }
    if (!_isCurrent(call)) return;
    call._mediaReady = true;
    if (call.video) await _setSpeaker(call, true, reportFailure: false);
    if (_isCurrent(call)) notifyListeners();
  }

  Future<void> _receiveDescription(
    NetConnectCall call,
    RTCSessionDescription description,
  ) async {
    final connection = call._connection!;
    await connection.setRemoteDescription(description);
    call._remoteDescriptionSet = true;
    for (final candidate in call._remoteIce) {
      if (!_isCurrent(call)) return;
      await connection.addCandidate(candidate);
    }
    call._remoteIce.clear();
    if (description.type == 'offer' && _isCurrent(call)) {
      await _sendDescription(call, await connection.createAnswer());
    }
  }

  Future<void> _sendDescription(
    NetConnectCall call,
    RTCSessionDescription description,
  ) async {
    if (!_isCurrent(call)) return;
    await call._connection!.setLocalDescription(description);
    if (!_isCurrent(call)) return;
    await _session.sendCall(description.type!, call.id, {
      'sdp': description.sdp,
    });
    call._localDescriptionSent = true;
    for (final candidate in call._localIce) {
      if (!_isCurrent(call)) return;
      await _sendCandidate(call, candidate);
    }
    call._localIce.clear();
  }

  Future<void> _sendCandidate(NetConnectCall call, RTCIceCandidate candidate) =>
      _session.sendCall('ice', call.id, candidate.toMap());

  void _onMediaState(NetConnectCall call, RTCPeerConnectionState state) {
    if (!_isCurrent(call)) return;
    switch (state) {
      case RTCPeerConnectionState.RTCPeerConnectionStateConnected:
        call._deadline?.cancel();
        call.stage = CallStage.connected;
        call._elapsed.start();
        call._clock ??= Timer.periodic(
          const Duration(seconds: 1),
          (_) => notifyListeners(),
        );
        notifyListeners();
      case RTCPeerConnectionState.RTCPeerConnectionStateDisconnected
          when call.stage == CallStage.connected:
        call.stage = CallStage.reconnecting;
        _setDeadline(
          call,
          const Duration(seconds: 10),
          'Koneksi media terputus.',
        );
        notifyListeners();
      case RTCPeerConnectionState.RTCPeerConnectionStateFailed ||
          RTCPeerConnectionState.RTCPeerConnectionStateClosed:
        _finish(
          call,
          sendEnd: true,
          reason: 'failed',
          notice: 'Koneksi media gagal. Periksa jaringan kedua perangkat.',
        );
      default:
        break;
    }
  }

  void _setDeadline(NetConnectCall call, Duration timeout, String message) {
    call._deadline?.cancel();
    call._deadline = Timer(
      timeout,
      () => _finish(call, sendEnd: true, reason: 'failed', notice: message),
    );
  }

  void _run(NetConnectCall call, Future<void> Function() work) {
    if (!_isCurrent(call)) return;
    call._work = call._work.then((_) async {
      if (!_isCurrent(call)) return;
      try {
        await work();
      } on Object catch (error) {
        _finish(
          call,
          sendEnd: true,
          reason: 'failed',
          notice: error is SessionApiException
              ? error.message
              : 'Panggilan gagal menyiapkan koneksi media.',
        );
      }
    });
  }

  Future<void> _sendEnd(String id, String? reason) async {
    try {
      await _session.sendCall('end', id, {'reason': ?reason});
    } on SessionApiException {
      // The server also clears the call when the signaling socket disconnects.
    }
  }

  void _finish(
    NetConnectCall call, {
    bool sendEnd = false,
    String? reason,
    String? notice,
  }) {
    if (!_isCurrent(call)) return;
    _current = null;
    call._deadline?.cancel();
    call._clock?.cancel();
    call._elapsed.stop();
    if (sendEnd) unawaited(_sendEnd(call.id, reason));
    _releasing = true;
    if (!_disposed) {
      notifyListeners();
      if (notice != null) showMessage(notice);
    }
    unawaited(_release(call));
  }

  Future<void> _release(NetConnectCall call) async {
    try {
      await call._work;
      await call._release();
    } on Object {
      // A native resource can already be closed after a connection failure.
    } finally {
      _releasing = false;
      if (!_disposed) notifyListeners();
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _session.removeListener(_onLink);
    unawaited(_subscription.cancel());
    hangUp();
    super.dispose();
  }
}

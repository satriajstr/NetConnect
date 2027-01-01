import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:material_ui/material_ui.dart';

import 'call_controller.dart';
import 'chat_models.dart';
import 'netconnect_theme.dart';
import 'session.dart';

class GroupParticipant {
  GroupParticipant(this.profile, this.connection);
  final UserProfile profile;
  final RTCPeerConnection connection;
  final localIce = <RTCIceCandidate>[];
  final remoteIce = <RTCIceCandidate>[];
  RTCVideoRenderer? renderer;
  bool sent = false;
  bool remoteSet = false;
  bool connected = false;

  Future<void> close() async {
    connection.onIceCandidate = null;
    connection.onTrack = null;
    connection.onConnectionState = null;
    try {
      await connection.dispose();
    } finally {
      await renderer?.dispose();
    }
  }
}

class GroupCall {
  GroupCall(this.id, this.mode, this.inviter);
  final String id;
  final CallMode mode;
  final UserProfile? inviter;
  final peers = <String, GroupParticipant>{};
  MediaStream? stream;
  RTCVideoRenderer? local;
  Future<void> queue = Future.value();
  Timer? deadline;
  bool accepting = false;
  bool muted = false;
  bool cameraOn = true;
  bool get video => mode == CallMode.video;
  bool get ringing => inviter != null && !accepting;
}

class GroupCallController extends ChangeNotifier {
  GroupCallController(this.session, this.directBusy, this.notice) {
    _events = session.groupEvents.listen(_event);
    session.addListener(_link);
  }

  final SessionController session;
  final bool Function() directBusy;
  final ValueChanged<String> notice;
  late final StreamSubscription<Map<String, dynamic>> _events;
  GroupCall? current;
  bool _foreground = true;
  bool _releasing = false;
  bool _disposed = false;

  bool get available =>
      supportsCalls &&
      _foreground &&
      !_releasing &&
      current == null &&
      !directBusy() &&
      session.link == LanLink.connected;

  void foreground(bool value) {
    _foreground = value;
    if (!value) hangUp();
    if (!_disposed) notifyListeners();
  }

  void _link() {
    if (current case final call? when session.link != LanLink.connected) {
      _finish(call, signal: false, message: 'The server connection was lost.');
    }
  }

  void _set(GroupCall call) {
    current = call;
    call.deadline = Timer(
      const Duration(seconds: 45),
      () => _finish(call, message: 'No media connection was established.'),
    );
    notifyListeners();
  }

  void start(List<ChatPeer> contacts, CallMode mode) {
    if (!available || contacts.length < 2 || contacts.length > 3) return;
    final random = Random.secure();
    final id = base64Url
        .encode(List.generate(16, (_) => random.nextInt(256)))
        .replaceAll('=', '');
    final call = GroupCall(id, mode, null);
    _set(call);
    _task(call, () async {
      if (await _media(call)) {
        await session.sendGroup('invite', id, {
          'mode': mode.name,
          'peerIds': contacts.map((p) => p.id).toList(),
        });
      }
    });
  }

  void accept() {
    final call = current;
    if (call == null || !call.ringing) return;
    call.accepting = true;
    notifyListeners();
    _task(call, () async {
      if (await _media(call)) await session.sendGroup('accept', call.id);
    });
  }

  Future<bool> _media(GroupCall call) async {
    try {
      call.stream = await navigator.mediaDevices.getUserMedia({
        'audio': true,
        'video': call.video
            ? {
                'facingMode': 'user',
                'width': 640,
                'height': 360,
                'frameRate': 20,
              }
            : false,
      });
    } on Object {
      throw const SessionApiException(
        'Check the microphone and camera permissions.',
      );
    }
    if (current != call) return false;
    if (call.video) {
      final renderer = call.local = RTCVideoRenderer();
      await renderer.initialize();
      if (current != call) return false;
      await renderer.setSrcObject(stream: call.stream);
    }
    try {
      await Helper.setSpeakerphoneOn(true);
    } on Object {
      /* Keep the existing audio route. */
    }
    if (current == call) notifyListeners();
    return current == call;
  }

  void toggleMute() {
    final call = current;
    if (call == null || call.stream == null) return;
    call.muted = !call.muted;
    for (final track in call.stream!.getAudioTracks()) {
      track.enabled = !call.muted;
    }
    notifyListeners();
  }

  void toggleCamera() {
    final call = current;
    if (call == null || call.stream == null) return;
    call.cameraOn = !call.cameraOn;
    for (final track in call.stream!.getVideoTracks()) {
      track.enabled = call.cameraOn;
    }
    notifyListeners();
  }

  void hangUp() {
    if (current case final call?) _finish(call);
  }

  void _event(Map<String, dynamic> event) {
    if (event['id'] case final String id) {
      if (event['type'] == 'incoming') {
        if (!available) {
          unawaited(_end(id));
          return;
        }
        final host = UserProfile.fromJson(
          Map<String, dynamic>.from(event['peer'] as Map),
        );
        final mode = event['mode'] == 'video' ? CallMode.video : CallMode.voice;
        _set(GroupCall(id, mode, host));
        return;
      }
      final call = current;
      if (call == null || call.id != id) return;
      if (event['type'] == 'ended') {
        _finish(
          call,
          signal: false,
          message: event['reason'] == 'unanswered'
              ? 'No one answered.'
              : 'The group call ended.',
        );
        return;
      }
      _task(call, () async {
        if (event['type'] == 'peer') {
          final profile = UserProfile.fromJson(
            Map<String, dynamic>.from(event['peer'] as Map),
          );
          await _addPeer(call, profile, event['offer'] == true);
          return;
        }
        final peerId = event['peerId'];
        final peer = call.peers[peerId];
        if (peer == null) return;
        switch (event['type']) {
          case 'left':
            call.peers.remove(peerId);
            await peer.close();
            if (current == call) notifyListeners();
          case 'offer' || 'answer':
            final type = event['type'] as String;
            await peer.connection.setRemoteDescription(
              RTCSessionDescription(event['sdp'] as String, type),
            );
            peer.remoteSet = true;
            for (final ice in peer.remoteIce) {
              await peer.connection.addCandidate(ice);
            }
            peer.remoteIce.clear();
            if (type == 'offer') {
              await _description(
                call,
                peer,
                await peer.connection.createAnswer(),
              );
            }
          case 'ice':
            final ice = RTCIceCandidate(
              event['candidate'] as String,
              event['sdpMid'] as String?,
              event['sdpMLineIndex'] as int?,
            );
            if (peer.remoteSet) {
              await peer.connection.addCandidate(ice);
            } else {
              peer.remoteIce.add(ice);
            }
        }
      });
    }
  }

  Future<void> _addPeer(GroupCall call, UserProfile profile, bool offer) async {
    final connection = await createPeerConnection({
      'iceServers': [],
      'sdpSemantics': 'unified-plan',
    });
    final peer = GroupParticipant(profile, connection);
    call.peers[profile.id] = peer;
    if (current != call) return;
    if (call.video) {
      final renderer = peer.renderer = RTCVideoRenderer();
      await renderer.initialize();
    }
    if (current != call) return;
    connection.onTrack = (event) {
      if (event.track.kind == 'video' && event.streams.isNotEmpty) {
        _task(call, () async {
          await peer.renderer?.setSrcObject(
            stream: event.streams.first,
            trackId: event.track.id,
          );
        });
      }
    };
    connection.onIceCandidate = (candidate) {
      if (current != call || candidate.candidate?.isNotEmpty != true) return;
      if (peer.sent) {
        _task(call, () => _ice(call, peer, candidate));
      } else {
        peer.localIce.add(candidate);
      }
    };
    connection.onConnectionState = (state) {
      if (current != call || call.peers[profile.id] != peer) return;
      peer.connected =
          state == RTCPeerConnectionState.RTCPeerConnectionStateConnected;
      if (peer.connected) call.deadline?.cancel();
      if (!call.peers.values.any((p) => p.connected)) {
        call.deadline?.cancel();
        call.deadline = Timer(
          const Duration(seconds: 20),
          () => _finish(call, message: 'The media connection was lost.'),
        );
      }
      notifyListeners();
    };
    for (final track in call.stream!.getTracks()) {
      await connection.addTrack(track, call.stream!);
    }
    if (offer) await _description(call, peer, await connection.createOffer());
    if (current == call) notifyListeners();
  }

  Future<void> _description(
    GroupCall call,
    GroupParticipant peer,
    RTCSessionDescription value,
  ) async {
    if (current != call) return;
    await peer.connection.setLocalDescription(value);
    if (current != call) return;
    await session.sendGroup(value.type!, call.id, {
      'peerId': peer.profile.id,
      'sdp': value.sdp,
    });
    peer.sent = true;
    for (final candidate in peer.localIce) {
      await _ice(call, peer, candidate);
    }
    peer.localIce.clear();
  }

  Future<void> _ice(
    GroupCall call,
    GroupParticipant peer,
    RTCIceCandidate ice,
  ) => session.sendGroup('ice', call.id, {
    'peerId': peer.profile.id,
    ...ice.toMap(),
  });

  void _task(GroupCall call, Future<void> Function() work) {
    call.queue = call.queue.then((_) async {
      if (current != call) return;
      try {
        await work();
      } on SessionApiException catch (error) {
        if (error.code != 'STALE') _finish(call, message: error.message);
      } on Object {
        _finish(call, message: 'The group call could not connect.');
      }
    });
  }

  Future<void> _end(String id) async {
    try {
      await session.sendGroup('end', id);
    } on SessionApiException {
      /* Disconnected devices are removed on the server. */
    }
  }

  void _finish(GroupCall call, {bool signal = true, String? message}) {
    if (current != call) return;
    current = null;
    call.deadline?.cancel();
    _releasing = true;
    if (signal) unawaited(_end(call.id));
    if (!_disposed) {
      notifyListeners();
      if (message != null) notice(message);
    }
    unawaited(_release(call));
  }

  Future<void> _release(GroupCall call) async {
    try {
      await call.queue;
      await Future.wait([
        for (final peer in call.peers.values) peer.close(),
        if (call.local case final local?) local.dispose(),
        if (call.stream case final stream?)
          () async {
            try {
              await Future.wait(
                stream.getTracks().map((track) => track.stop()),
              );
            } finally {
              await stream.dispose();
            }
          }(),
      ]);
    } on Object {
      /* Native media may already be closed. */
    } finally {
      _releasing = false;
      if (!_disposed) notifyListeners();
    }
  }

  @override
  void dispose() {
    _disposed = true;
    session.removeListener(_link);
    unawaited(_events.cancel());
    hangUp();
    super.dispose();
  }
}

class GroupCallPage extends StatelessWidget {
  const GroupCallPage(this.call, this.controller, {super.key});
  final GroupCall call;
  final GroupCallController controller;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(
        title: Text(call.video ? 'Group video call' : 'Group voice call'),
        automaticallyImplyLeading: false,
      ),
      body: PastelBackground(
        child: SafeArea(
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.all(16),
                child: Text(
                  call.ringing
                      ? '${call.inviter!.name} is inviting you.'
                      : call.peers.values.any((peer) => peer.connected)
                      ? 'Connected'
                      : 'Waiting for participants…',
                ),
              ),
              Expanded(
                child: GridView.count(
                  crossAxisCount: 2,
                  padding: const EdgeInsets.all(16),
                  crossAxisSpacing: 10,
                  mainAxisSpacing: 10,
                  children: [
                    if (call.stream != null)
                      _GroupTile(
                        'You',
                        call.cameraOn ? call.local : null,
                        mirror: true,
                      ),
                    for (final peer in call.peers.values)
                      _GroupTile(peer.profile.name, peer.renderer),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.all(18),
                child: Wrap(
                  spacing: 12,
                  children: [
                    if (call.ringing)
                      IconButton.filled(
                        tooltip: 'Accept',
                        onPressed: controller.accept,
                        icon: const Icon(Icons.call_outlined),
                      ),
                    if (call.stream != null)
                      IconButton.filledTonal(
                        tooltip: call.muted
                            ? 'Unmute microphone'
                            : 'Mute microphone',
                        onPressed: controller.toggleMute,
                        icon: Icon(
                          call.muted ? Icons.mic_off_outlined : Icons.mic_none,
                        ),
                      ),
                    if (call.video && call.stream != null)
                      IconButton.filledTonal(
                        tooltip: call.cameraOn
                            ? 'Turn camera off'
                            : 'Turn camera on',
                        onPressed: controller.toggleCamera,
                        icon: Icon(
                          call.cameraOn
                              ? Icons.videocam_outlined
                              : Icons.videocam_off_outlined,
                        ),
                      ),
                    IconButton.filled(
                      style: IconButton.styleFrom(
                        backgroundColor: colors.error,
                        foregroundColor: colors.onError,
                      ),
                      tooltip: 'Leave call',
                      onPressed: controller.hangUp,
                      icon: const Icon(Icons.call_end_outlined),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _GroupTile extends StatelessWidget {
  const _GroupTile(this.label, this.renderer, {this.mirror = false});
  final String label;
  final RTCVideoRenderer? renderer;
  final bool mirror;
  @override
  Widget build(BuildContext context) => Card(
    clipBehavior: Clip.antiAlias,
    child: Stack(
      fit: StackFit.expand,
      children: [
        if (renderer case final video?)
          RTCVideoView(
            video,
            mirror: mirror,
            objectFit: RTCVideoViewObjectFit.RTCVideoViewObjectFitCover,
          )
        else
          const Center(child: Icon(Icons.person_outline, size: 34)),
        Align(
          alignment: Alignment.bottomCenter,
          child: ColoredBox(
            color: Theme.of(context).colorScheme.surface,
            child: Padding(
              padding: const EdgeInsets.all(6),
              child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis),
            ),
          ),
        ),
      ],
    ),
  );
}

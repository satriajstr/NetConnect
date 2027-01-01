import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:material_ui/material_ui.dart';

import 'call_controller.dart';
import 'netconnect_theme.dart';
import 'profile_avatar.dart';
import 'session.dart';

class CallPage extends StatelessWidget {
  const CallPage({
    required this.call,
    required this.controller,
    this.session,
    super.key,
  });

  final NetConnectCall call;
  final CallController controller;
  final SessionController? session;

  String get _duration {
    final elapsed = call.elapsed;
    final minutes = elapsed.inMinutes.toString().padLeft(2, '0');
    final seconds = elapsed.inSeconds.remainder(60).toString().padLeft(2, '0');
    return '$minutes:$seconds';
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final incoming = call.stage == CallStage.incoming;
    final outgoing = call.stage == CallStage.outgoing;
    final stageLabel = switch (call.stage) {
      CallStage.incoming =>
        call.video ? 'Panggilan video masuk' : 'Panggilan suara masuk',
      CallStage.outgoing => 'Memanggil…',
      CallStage.connecting => 'Menghubungkan media…',
      CallStage.connected => 'Media terhubung · $_duration',
      CallStage.reconnecting => 'Memulihkan koneksi media…',
    };
    final local = call.localVideo;
    final remote = call.remoteVideo;
    final identity = Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          call.peer.name,
          style: theme.textTheme.headlineSmall?.copyWith(
            fontWeight: FontWeight.w600,
          ),
          textAlign: TextAlign.center,
        ),
        const SizedBox(height: 6),
        Text(stageLabel, textAlign: TextAlign.center),
      ],
    );
    final waiting = Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ProfileAvatar(radius: 52, profile: call.peer, session: session),
            const SizedBox(height: 20),
            identity,
          ],
        ),
      ),
    );
    return Scaffold(
      backgroundColor: colors.surface,
      appBar: AppBar(
        automaticallyImplyLeading: false,
        title: Text(call.video ? 'Panggilan video' : 'Panggilan suara'),
      ),
      body: PastelBackground(
        child: SafeArea(
          child: Column(
            children: [
              Expanded(
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    if (remote != null && call.mediaReady)
                      ValueListenableBuilder<RTCVideoValue>(
                        valueListenable: remote,
                        builder: (context, value, _) =>
                            value.renderVideo && value.width > 0
                            ? Stack(
                                fit: StackFit.expand,
                                children: [
                                  RTCVideoView(
                                    remote,
                                    objectFit: RTCVideoViewObjectFit
                                        .RTCVideoViewObjectFitCover,
                                  ),
                                  Align(
                                    alignment: Alignment.topCenter,
                                    child: Card(
                                      margin: const EdgeInsets.all(12),
                                      color: colors.surface.withValues(
                                        alpha: 0.94,
                                      ),
                                      child: Padding(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 16,
                                          vertical: 8,
                                        ),
                                        child: identity,
                                      ),
                                    ),
                                  ),
                                ],
                              )
                            : waiting,
                      )
                    else
                      waiting,
                    if (local != null && call.mediaReady && call.cameraOn)
                      PositionedDirectional(
                        end: 16,
                        bottom: 16,
                        child: ClipRRect(
                          borderRadius: BorderRadius.circular(16),
                          child: ColoredBox(
                            color: colors.surfaceContainerHighest,
                            child: SizedBox(
                              width: 100,
                              height: 132,
                              child: RTCVideoView(
                                local,
                                mirror: true,
                                objectFit: RTCVideoViewObjectFit
                                    .RTCVideoViewObjectFitCover,
                              ),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
                child: Wrap(
                  alignment: WrapAlignment.center,
                  spacing: 10,
                  runSpacing: 10,
                  children: [
                    if (call.mediaReady) ...[
                      IconButton.filledTonal(
                        tooltip: call.muted
                            ? 'Nyalakan mikrofon'
                            : 'Bisukan mikrofon',
                        onPressed: controller.toggleMute,
                        icon: Icon(call.muted ? Icons.mic_off : Icons.mic),
                      ),
                      IconButton.filledTonal(
                        tooltip: call.speaker
                            ? 'Nonaktifkan speaker'
                            : 'Aktifkan speaker',
                        onPressed: controller.toggleSpeaker,
                        icon: Icon(
                          call.speaker ? Icons.volume_up : Icons.hearing,
                        ),
                      ),
                      if (call.video)
                        IconButton.filledTonal(
                          tooltip: call.cameraOn
                              ? 'Matikan kamera'
                              : 'Nyalakan kamera',
                          onPressed: controller.toggleCamera,
                          icon: Icon(
                            call.cameraOn ? Icons.videocam : Icons.videocam_off,
                          ),
                        ),
                    ],
                    FilledButton.icon(
                      style: FilledButton.styleFrom(
                        backgroundColor: colors.error,
                        foregroundColor: colors.onError,
                      ),
                      onPressed: controller.hangUp,
                      icon: const Icon(Icons.call_end),
                      label: Text(
                        incoming
                            ? 'Tolak'
                            : outgoing
                            ? 'Batal'
                            : 'Akhiri',
                      ),
                    ),
                    if (incoming)
                      FilledButton.icon(
                        onPressed: controller.accept,
                        icon: Icon(call.video ? Icons.videocam : Icons.call),
                        label: const Text('Terima'),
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

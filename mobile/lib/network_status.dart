import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:material_ui/material_ui.dart';

import 'session.dart';

class NetworkStatus extends StatefulWidget {
  const NetworkStatus({
    required this.server,
    required this.link,
    required this.expanded,
    required this.onToggle,
    this.onReconnect,
    super.key,
  });

  final Uri server;
  final LanLink link;
  final bool expanded;
  final VoidCallback onToggle;
  final VoidCallback? onReconnect;

  @override
  State<NetworkStatus> createState() => _NetworkStatusState();
}

class _NetworkStatusState extends State<NetworkStatus> {
  final _connectivity = Connectivity();
  List<ConnectivityResult>? _networks;
  late final StreamSubscription<List<ConnectivityResult>> _subscription;
  late final AppLifecycleListener _lifecycle;
  int _reading = 0;

  @override
  void initState() {
    super.initState();
    _subscription = _connectivity.onConnectivityChanged.listen(
      _update,
      onError: _onError,
    );
    _lifecycle = AppLifecycleListener(onResume: () => unawaited(_read()));
    unawaited(_read());
  }

  Future<void> _read() async {
    final reading = ++_reading;
    try {
      final networks = await _connectivity.checkConnectivity();
      if (reading == _reading) _update(networks);
    } on Object catch (error) {
      if (reading == _reading) _onError(error);
    }
  }

  void _update(List<ConnectivityResult> networks) {
    _reading++;
    if (mounted) setState(() => _networks = networks);
  }

  void _onError(Object error) {
    _reading++;
    if (mounted) setState(() => _networks = null);
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    unawaited(_subscription.cancel());
    super.dispose();
  }

  String get _networkLabel {
    final networks = _networks;
    if (networks == null || networks.isEmpty) return 'Unknown';
    return networks
        .map(
          (network) => switch (network) {
            ConnectivityResult.wifi => 'Wi-Fi',
            ConnectivityResult.mobile => 'Mobile data',
            ConnectivityResult.ethernet => 'Ethernet',
            ConnectivityResult.vpn => 'VPN',
            ConnectivityResult.bluetooth => 'Bluetooth',
            ConnectivityResult.satellite => 'Satellite',
            ConnectivityResult.other => 'Other network',
            ConnectivityResult.none => 'No network',
          },
        )
        .toSet()
        .join(' · ');
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final (icon, status) = switch (widget.link) {
      LanLink.connected => (Icons.check_circle_outline, 'Connected'),
      LanLink.connecting => (Icons.sync, 'Connecting to server…'),
      LanLink.disconnected => (Icons.link_off, 'Server disconnected'),
    };
    final statusColor = widget.link == LanLink.disconnected
        ? colors.error
        : colors.primary;
    final statusBackground = widget.link == LanLink.disconnected
        ? colors.errorContainer
        : colors.primaryContainer;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                DecoratedBox(
                  decoration: BoxDecoration(
                    color: statusBackground,
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.all(8),
                    child: Icon(icon, color: statusColor, size: 20),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    status,
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
                if (widget.link == LanLink.disconnected)
                  IconButton(
                    tooltip: 'Reconnect',
                    onPressed: widget.onReconnect,
                    icon: const Icon(Icons.refresh),
                  ),
                IconButton(
                  tooltip: widget.expanded
                      ? 'Hide server details'
                      : 'Show server details',
                  onPressed: widget.onToggle,
                  icon: AnimatedRotation(
                    turns: widget.expanded ? .5 : 0,
                    duration: const Duration(milliseconds: 200),
                    child: const Icon(Icons.expand_more),
                  ),
                ),
              ],
            ),
            AnimatedSize(
              duration: const Duration(milliseconds: 200),
              alignment: Alignment.topCenter,
              child: widget.expanded
                  ? GestureDetector(
                      onVerticalDragEnd: (details) {
                        if ((details.primaryVelocity ?? 0) < -80) {
                          widget.onToggle();
                        }
                      },
                      child: Column(
                        children: [
                          const SizedBox(height: 14),
                          _NetworkDetail(
                            Icons.dns_outlined,
                            'NetConnect server',
                            widget.server.origin,
                          ),
                          const SizedBox(height: 12),
                          _NetworkDetail(
                            Icons.network_check,
                            'Device network',
                            _networkLabel,
                          ),
                        ],
                      ),
                    )
                  : const SizedBox.shrink(),
            ),
          ],
        ),
      ),
    );
  }
}

class _NetworkDetail extends StatelessWidget {
  const _NetworkDetail(this.icon, this.label, this.value);

  final IconData icon;
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Row(
      children: [
        Icon(icon, color: theme.colorScheme.onSurfaceVariant, size: 19),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                label,
                style: theme.textTheme.labelMedium?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
              const SizedBox(height: 2),
              Text(value, style: theme.textTheme.bodyMedium),
            ],
          ),
        ),
      ],
    );
  }
}

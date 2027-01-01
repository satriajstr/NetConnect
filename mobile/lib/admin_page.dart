import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'session.dart';

class AdminPage extends StatefulWidget {
  const AdminPage(this.session, {required this.statistics, super.key});
  final SessionController session;
  final bool statistics;

  @override
  State<AdminPage> createState() => _AdminPageState();
}

class _AdminPageState extends State<AdminPage> {
  late final Timer _timer;
  Map<String, dynamic>? _data;
  String? _error;
  bool _pending = false;

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(
      Duration(milliseconds: widget.statistics ? 5000 : 1500),
      (_) => _refresh(),
    );
    unawaited(_refresh());
  }

  Future<void> _refresh() async {
    if (_pending ||
        !widget.session.isAdmin ||
        WidgetsBinding.instance.lifecycleState == AppLifecycleState.paused) {
      return;
    }
    if (widget.session.link != LanLink.connected) {
      if (mounted) {
        setState(() {
          _data = null;
          _error = 'Server disconnected.';
        });
      }
      return;
    }
    _pending = true;
    try {
      final result = await (widget.statistics
          ? widget.session.userStatistics()
          : widget.session.serverPerformance());
      if (mounted) {
        setState(() {
          _error = null;
          _data = result;
        });
      }
    } on SessionApiException catch (error) {
      if (mounted) {
        setState(() {
          _data = null;
          _error = error.message;
        });
      }
    } finally {
      _pending = false;
    }
  }

  @override
  void dispose() {
    _timer.cancel();
    super.dispose();
  }

  Future<void> _port(Map listener) async {
    var value = '${listener['savedPort']}';
    final port = await showDialog<int>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('HTTPS port'),
        content: TextFormField(
          initialValue: value,
          keyboardType: TextInputType.number,
          onChanged: (input) => value = input,
          decoration: const InputDecoration(
            helperText: 'Applies after the server restarts.',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, int.tryParse(value)),
            child: const Text('Save'),
          ),
        ],
      ),
    );
    if (port == null || !mounted) return;
    try {
      final result = await widget.session.saveServerPort(port);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              result['restartRequired'] == true
                  ? 'Port saved. Restart the server to apply it.'
                  : 'This port is already active.',
            ),
          ),
        );
      }
      await _refresh();
    } on SessionApiException catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(error.message)));
      }
    }
  }

  String number(Object? value, [String unit = '']) => value is num
      ? '${value.toStringAsFixed(value is int ? 0 : 1)}$unit'
      : '—';

  @override
  Widget build(BuildContext context) {
    if (_error case final error?) return Center(child: Text(error));
    final info = _data;
    if (info == null) return const Center(child: CircularProgressIndicator());
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final dark = theme.brightness == Brightness.dark;
    final ramLine = dark ? const Color(0xffd3b5f0) : const Color(0xff735391);
    final ram = info['memoryTotalBytes'] as num?;
    final used = info['memoryUsedBytes'] as num?;
    final colors = [
      scheme.primaryContainer,
      dark ? const Color(0xff352944) : const Color(0xfff1ecf7),
      dark ? const Color(0xff253747) : const Color(0xffe8f1f7),
      scheme.surfaceContainerLow,
    ];
    final rows = widget.statistics
        ? [
            ('Total accounts', number(info['total'])),
            ('Online users', number(info['online'])),
            ('Active accounts', number(info['active'])),
            ('Administrators', number(info['admins'])),
            ('Disabled accounts', number(info['disabled'])),
          ]
        : [
            ('Host CPU', number(info['cpuPercent'], '%')),
            (
              'Host RAM',
              number(
                ram != null && ram > 0 && used != null
                    ? used * 100 / ram
                    : null,
                '%',
              ),
            ),
            ('Live connections', number(info['sockets'])),
            ('Call sessions', number(info['calls'])),
          ];
    return LayoutBuilder(
      builder: (context, size) => ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Wrap(
            spacing: 10,
            runSpacing: 10,
            children: [
              for (final (index, row) in rows.indexed)
                SizedBox(
                  width: (size.maxWidth - 43) / 2,
                  child: Card(
                    color: colors[index % colors.length],
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(row.$1),
                          const SizedBox(height: 5),
                          Text(row.$2, style: theme.textTheme.titleLarge),
                        ],
                      ),
                    ),
                  ),
                ),
            ],
          ),
          if (!widget.statistics) ...[
            const SizedBox(height: 14),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Server performance',
                      style: theme.textTheme.titleMedium,
                    ),
                    const Text('CPU and RAM · last five seconds'),
                    const SizedBox(height: 12),
                    Semantics(
                      label:
                          'CPU and RAM percentages over the last five seconds',
                      child: SizedBox(
                        height: 135,
                        width: double.infinity,
                        child: CustomPaint(
                          painter: _PerformanceGraph(
                            info['recent'] as List? ?? [],
                            info['checkedAt'] as int,
                            scheme.primary,
                            ramLine,
                            scheme.outlineVariant,
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(height: 10),
                    Wrap(
                      spacing: 12,
                      children: [
                        Text(
                          '● CPU',
                          style: TextStyle(color: theme.colorScheme.primary),
                        ),
                        Text('● RAM', style: TextStyle(color: ramLine)),
                      ],
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 12),
            Card(
              child: Column(
                children: [
                  ListTile(
                    title: const Text('Database latency'),
                    trailing: Text(number(info['databaseMs'], ' ms')),
                  ),
                  ListTile(
                    title: const Text('Event loop p95'),
                    trailing: Text(number(info['eventLoopDelayMs'], ' ms')),
                  ),
                  if (info['listener'] case final Map listener)
                    ListTile(
                      leading: const Icon(Icons.dns_outlined),
                      title: const Text('HTTPS port'),
                      subtitle: listener['restartRequired'] == true
                          ? Text('Pending restart: ${listener['savedPort']}')
                          : null,
                      trailing: Text('${listener['port']}'),
                      onTap: () => _port(listener),
                    ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _PerformanceGraph extends CustomPainter {
  _PerformanceGraph(
    this.samples,
    this.at,
    this.cpuColor,
    this.ramColor,
    this.gridColor,
  );
  final List samples;
  final int at;
  final Color cpuColor;
  final Color ramColor;
  final Color gridColor;

  @override
  void paint(Canvas canvas, Size size) {
    final bottom = size.height - 8;
    final width = size.width - 14;
    for (final fraction in [0.0, .25, .5, .75, 1.0]) {
      final y = 7 + (bottom - 7) * fraction;
      canvas.drawLine(
        Offset(7, y),
        Offset(width + 7, y),
        Paint()..color = gridColor,
      );
    }
    final traces = <({Path line, Path area, Color color, Offset? last})>[];
    for (final (key, color) in [('cpu', cpuColor), ('ram', ramColor)]) {
      final path = Path();
      final area = Path();
      Offset? last;
      Offset? lastPoint;
      int? previous;
      void closeArea() {
        if (last case final point?) {
          area.lineTo(point.dx, bottom);
          area.close();
        }
        last = null;
        previous = null;
      }

      for (final sample in samples.whereType<Map>()) {
        final timestamp = sample['at'];
        final value = sample[key];
        if (timestamp is! int || at - timestamp > 5000) {
          continue;
        }
        if (value is! num) {
          closeArea();
          continue;
        }
        final point = Offset(
          7 + width * (1 - (at - timestamp) / 5000),
          bottom - (bottom - 7) * value.clamp(0, 100) / 100,
        );
        if (previous == null || timestamp - previous! > 3000) {
          closeArea();
          area.moveTo(point.dx, bottom);
          path.moveTo(point.dx, point.dy);
        } else {
          path.lineTo(point.dx, point.dy);
        }
        area.lineTo(point.dx, point.dy);
        previous = timestamp;
        last = point;
        lastPoint = point;
      }
      closeArea();
      traces.add((line: path, area: area, color: color, last: lastPoint));
    }
    for (final trace in traces) {
      canvas.drawPath(
        trace.area,
        Paint()..color = trace.color.withValues(alpha: .18),
      );
    }
    for (final trace in traces) {
      canvas.drawPath(
        trace.line,
        Paint()
          ..color = trace.color
          ..strokeWidth = 2
          ..style = PaintingStyle.stroke
          ..strokeCap = StrokeCap.round,
      );
      if (trace.last case final point?) {
        canvas.drawCircle(point, 3, Paint()..color = trace.color);
      }
    }
  }

  @override
  bool shouldRepaint(_PerformanceGraph oldDelegate) =>
      at != oldDelegate.at ||
      cpuColor != oldDelegate.cpuColor ||
      ramColor != oldDelegate.ramColor ||
      gridColor != oldDelegate.gridColor;
}

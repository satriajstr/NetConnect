import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:material_ui/material_ui.dart';

import 'call_controller.dart';
import 'chat_models.dart';
import 'profile_avatar.dart';
import 'session.dart';

class ChatPage extends StatefulWidget {
  const ChatPage({
    super.key,
    required this.session,
    required this.calls,
    required this.peer,
    required this.onBack,
  });

  final SessionController session;
  final CallController calls;
  final ChatPeer peer;
  final VoidCallback onBack;

  @override
  State<ChatPage> createState() => _ChatPageState();
}

class _ChatPageState extends State<ChatPage> {
  final _messages = <int, ChatMessage>{};
  List<ScheduledMessage> _scheduled = [];
  final _draft = TextEditingController();
  late final StreamSubscription<String> _changes;
  late final AppLifecycleListener _lifecycle;
  late LanLink _previousLink;
  int? _after;
  int _readThrough = 0;
  bool _hasOlder = false;
  bool _syncing = false;
  bool _syncRequested = false;
  bool _loadingOlder = false;
  bool _sending = false;
  bool _offerSchedule = false;
  ({String id, String text})? _pending;
  String? _historyError;
  String? _sendError;

  SessionController get _session => widget.session;
  bool get _connected => _session.link == LanLink.connected;

  @override
  void initState() {
    super.initState();
    _previousLink = _session.link;
    _session.addListener(_linkChanged);
    _changes = _session.chatChanges.listen((peerId) {
      if (peerId == widget.peer.id) unawaited(_sync());
    });
    _lifecycle = AppLifecycleListener(onResume: () => unawaited(_sync()));
    unawaited(_sync());
  }

  void _linkChanged() {
    final resumed = _previousLink != LanLink.connected && _connected;
    _previousLink = _session.link;
    if (resumed) unawaited(_sync());
  }

  Future<void> _sync() async {
    _syncRequested = true;
    if (_syncing || !_connected) return;
    setState(() {
      _syncing = true;
      _historyError = null;
    });
    try {
      while (mounted && _connected && _syncRequested) {
        _syncRequested = false;
        final firstPage = _after == null;
        final page = await _session.listMessages(widget.peer, after: _after);
        if (!mounted) return;
        setState(() {
          if (firstPage) _hasOlder = page.hasMore;
          for (final message in page.messages) {
            _messages[message.id] = message;
          }
          _after = page.messages.lastOrNull?.id ?? _after ?? 0;
          // The first page reports older messages. Catch-up pages report newer ones.
          if (!firstPage && page.hasMore) _syncRequested = true;
        });
      }
      if (mounted && _connected) {
        final unread = _messages.values
            .where((message) => message.senderId == widget.peer.id)
            .fold(_readThrough, (highest, message) => max(highest, message.id));
        if (unread > _readThrough &&
            widget.calls.current == null &&
            widget.calls.blocked?.call() != true &&
            WidgetsBinding.instance.lifecycleState ==
                AppLifecycleState.resumed) {
          await _session.markRead(widget.peer, unread);
          _readThrough = unread;
        }
        final scheduled = await _session.listScheduled(widget.peer);
        if (mounted) setState(() => _scheduled = scheduled);
      }
    } on SessionApiException catch (error) {
      if (mounted) setState(() => _historyError = error.message);
    } finally {
      if (mounted) setState(() => _syncing = false);
      if (mounted && _connected && _syncRequested && _historyError == null) {
        unawaited(_sync());
      }
    }
  }

  Future<void> _loadOlder() async {
    if (_loadingOlder || !_connected || _messages.isEmpty) return;
    setState(() {
      _loadingOlder = true;
      _historyError = null;
    });
    try {
      final earliest = _messages.keys.reduce(min);
      final page = await _session.listMessages(widget.peer, before: earliest);
      if (!mounted) return;
      setState(() {
        _hasOlder = page.hasMore;
        for (final message in page.messages) {
          _messages[message.id] = message;
        }
      });
    } on SessionApiException catch (error) {
      if (mounted) setState(() => _historyError = error.message);
    } finally {
      if (mounted) setState(() => _loadingOlder = false);
    }
  }

  Future<void> _send({bool schedule = false}) async {
    if (_sending || !_connected) return;
    final text = _draft.text.trim();
    if (text.isEmpty) return;
    if (text.length > 2000) {
      setState(
        () => _sendError = 'Messages can contain up to 2,000 characters.',
      );
      return;
    }
    final random = Random.secure();
    final pending =
        _pending ??
        (
          id: base64UrlEncode(List.generate(16, (_) => random.nextInt(256)))
              .substring(0, 22),
          text: text,
        );
    setState(() {
      _pending = pending;
      _sending = true;
      _sendError = null;
    });
    try {
      final sent = await _session.sendMessage(
        widget.peer,
        pending.id,
        pending.text,
        schedule: schedule,
      );
      if (!mounted) return;
      setState(() {
        if (sent != null) _messages[sent.id] = sent;
        _draft.clear();
        _pending = null;
        _offerSchedule = false;
      });
      unawaited(_sync());
    } on SessionApiException catch (error) {
      if (mounted) {
        setState(() {
          _sendError = error.message;
          _offerSchedule = error.code == 'OFFICE_CLOSED';
          if (error.status == 400 ||
              error.status == 404 ||
              error.status == 409) {
            _pending = null;
          }
        });
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _cancelScheduled(ScheduledMessage message) async {
    try {
      await _session.cancelScheduled(widget.peer, message.clientId);
      if (mounted) {
        setState(
          () => _scheduled = _scheduled
              .where((item) => item.clientId != message.clientId)
              .toList(),
        );
      }
    } on SessionApiException catch (error) {
      if (mounted) setState(() => _sendError = error.message);
    } finally {
      if (mounted) unawaited(_sync());
    }
  }

  @override
  void dispose() {
    _session.removeListener(_linkChanged);
    unawaited(_changes.cancel());
    _lifecycle.dispose();
    _draft.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final messages = _messages.values.toList()
      ..sort((a, b) => b.id.compareTo(a.id));
    final colors = Theme.of(context).colorScheme;
    final locale = MaterialLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(
        leading: BackButton(onPressed: widget.onBack),
        titleSpacing: 4,
        title: Row(
          children: [
            ProfileAvatar(radius: 16, profile: widget.peer, session: _session),
            const SizedBox(width: 10),
            Flexible(
              child: Text(widget.peer.name, overflow: TextOverflow.ellipsis),
            ),
          ],
        ),
        actions: [
          ListenableBuilder(
            listenable: widget.calls,
            builder: (context, _) => Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                IconButton.filledTonal(
                  tooltip: 'Voice call',
                  icon: const Icon(Icons.call_outlined),
                  onPressed: widget.calls.canCall
                      ? () => widget.calls.start(widget.peer, CallMode.voice)
                      : null,
                ),
                IconButton.filledTonal(
                  tooltip: 'Video call',
                  icon: const Icon(Icons.videocam_outlined),
                  onPressed: widget.calls.canCall
                      ? () => widget.calls.start(widget.peer, CallMode.video)
                      : null,
                ),
              ],
            ),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            if (!_connected)
              MaterialBanner(
                content: Text(
                  _session.link == LanLink.connecting
                      ? 'Connecting…'
                      : 'The LAN connection was lost.',
                ),
                actions: [
                  TextButton(
                    onPressed: _session.link == LanLink.disconnected
                        ? _session.reconnect
                        : null,
                    child: const Text('Reconnect'),
                  ),
                ],
              ),
            if (_historyError case final error?)
              ListTile(
                title: Text(error),
                trailing: TextButton(
                  onPressed: _connected ? _sync : null,
                  child: const Text('Refresh'),
                ),
              ),
            Expanded(
              child: messages.isEmpty
                  ? Center(
                      child: _syncing
                          ? const CircularProgressIndicator()
                          : Text(
                              _after == null
                                  ? 'Messages have not loaded'
                                  : 'No messages yet',
                            ),
                    )
                  : ListView.builder(
                      reverse: true,
                      padding: const EdgeInsets.all(12),
                      itemCount: messages.length + (_hasOlder ? 1 : 0),
                      itemBuilder: (context, index) {
                        if (index == messages.length) {
                          return Center(
                            child: TextButton(
                              onPressed: _connected && !_loadingOlder
                                  ? _loadOlder
                                  : null,
                              child: Text(
                                _loadingOlder
                                    ? 'Loading…'
                                    : 'Load older messages',
                              ),
                            ),
                          );
                        }
                        final message = messages[index];
                        final mine = message.senderId != widget.peer.id;
                        final time = TimeOfDay.fromDateTime(message.createdAt);
                        return Align(
                          key: ValueKey(message.id),
                          alignment: mine
                              ? Alignment.centerRight
                              : Alignment.centerLeft,
                          child: ConstrainedBox(
                            constraints: BoxConstraints(
                              maxWidth: min(
                                MediaQuery.sizeOf(context).width * 0.78,
                                520,
                              ),
                            ),
                            child: Container(
                              margin: const EdgeInsets.symmetric(vertical: 4),
                              decoration: BoxDecoration(
                                color: mine
                                    ? colors.primaryContainer
                                    : Theme.of(context).cardColor,
                                border: mine
                                    ? null
                                    : Border.all(color: colors.outlineVariant),
                                borderRadius: BorderRadius.only(
                                  topLeft: const Radius.circular(18),
                                  topRight: const Radius.circular(18),
                                  bottomLeft: Radius.circular(mine ? 18 : 5),
                                  bottomRight: Radius.circular(mine ? 5 : 18),
                                ),
                              ),
                              child: Padding(
                                padding: const EdgeInsets.symmetric(
                                  vertical: 8,
                                  horizontal: 12,
                                ),
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(message.text),
                                    const SizedBox(height: 2),
                                    Text(
                                      locale.formatTimeOfDay(time),
                                      style: Theme.of(context)
                                          .textTheme
                                          .labelSmall
                                          ?.copyWith(
                                            color: colors.onSurfaceVariant,
                                          ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        );
                      },
                    ),
            ),
            if (_sendError case final error?)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                child: Text(error, style: TextStyle(color: colors.error)),
              ),
            if (_scheduled.isNotEmpty)
              ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 126),
                child: ListView.builder(
                  shrinkWrap: true,
                  itemCount: _scheduled.length,
                  itemBuilder: (context, index) {
                    final message = _scheduled[index];
                    return ListTile(
                      dense: true,
                      title: Text(
                        message.text,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                      subtitle: const Text('Waiting for working hours'),
                      trailing: TextButton(
                        onPressed: _connected
                            ? () => _cancelScheduled(message)
                            : null,
                        child: const Text('Cancel'),
                      ),
                    );
                  },
                ),
              ),
            if (_offerSchedule)
              TextButton(
                onPressed: _connected && !_sending
                    ? () => _send(schedule: true)
                    : null,
                child: const Text('Send when working hours resume'),
              ),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Expanded(
                    child: TextField(
                      controller: _draft,
                      minLines: 1,
                      maxLines: 4,
                      readOnly: _pending != null,
                      decoration: const InputDecoration(labelText: 'Message'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  IconButton.filled(
                    tooltip: _pending != null ? 'Retry sending' : 'Send',
                    onPressed: _connected && !_sending ? _send : null,
                    icon: _sending
                        ? const SizedBox.square(
                            dimension: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : Icon(_pending != null ? Icons.refresh : Icons.send),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class UserProfile {
  const UserProfile({
    required this.id,
    required this.username,
    this.displayName,
    this.avatarId,
  });

  final String id;
  final String username;
  final String? displayName;
  final String? avatarId;

  String get name => displayName ?? username;

  factory UserProfile.fromJson(Map<String, dynamic> json) => UserProfile(
    id: json['id'] as String,
    username: json['username'] as String,
    displayName: json['displayName'] as String?,
    avatarId: json['avatarId'] as String?,
  );
}

class ChatPeer extends UserProfile {
  const ChatPeer({
    required super.id,
    required super.username,
    super.displayName,
    super.avatarId,
    this.lastMessage,
    this.unreadCount = 0,
  });

  final ChatPreview? lastMessage;
  final int unreadCount;

  factory ChatPeer.fromJson(Map<String, dynamic> json) {
    final profile = UserProfile.fromJson(json);
    final preview = json['lastMessage'];
    return ChatPeer(
      id: profile.id,
      username: profile.username,
      displayName: profile.displayName,
      avatarId: profile.avatarId,
      unreadCount: json['unreadCount'] as int? ?? 0,
      lastMessage: preview is Map<String, dynamic>
          ? ChatPreview.fromJson(preview)
          : null,
    );
  }
}

class ChatPreview {
  const ChatPreview(this.text, this.createdAt);

  final String text;
  final DateTime createdAt;

  factory ChatPreview.fromJson(Map<String, dynamic> json) => ChatPreview(
    json['text'] as String,
    DateTime.fromMillisecondsSinceEpoch(json['createdAt'] as int),
  );
}

class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.senderId,
    required this.text,
    required this.createdAt,
  });

  final int id;
  final String senderId;
  final String text;
  final DateTime createdAt;

  factory ChatMessage.fromJson(Map<String, dynamic> json) => ChatMessage(
    id: json['id'] as int,
    senderId: json['senderId'] as String,
    text: json['text'] as String,
    createdAt: DateTime.fromMillisecondsSinceEpoch(json['createdAt'] as int),
  );
}

class ScheduledMessage {
  const ScheduledMessage(this.clientId, this.text);

  final String clientId;
  final String text;

  factory ScheduledMessage.fromJson(Map<String, dynamic> json) =>
      ScheduledMessage(json['clientId'] as String, json['text'] as String);
}

class MessagePage {
  const MessagePage(this.messages, {required this.hasMore});

  final List<ChatMessage> messages;
  final bool hasMore;

  factory MessagePage.fromJson(Map<String, dynamic> json) => MessagePage(
    (json['messages'] as List<dynamic>)
        .map((value) => ChatMessage.fromJson(value as Map<String, dynamic>))
        .toList(),
    hasMore: json['hasMore'] as bool,
  );
}

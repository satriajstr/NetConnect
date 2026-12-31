class ChatPeer {
  const ChatPeer({required this.id, required this.username});

  final String id;
  final String username;

  factory ChatPeer.fromJson(Map<String, dynamic> json) =>
      ChatPeer(id: json['id'] as String, username: json['username'] as String);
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

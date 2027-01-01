import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';

import 'chat_models.dart';
import 'session.dart';

class ProfileAvatar extends StatelessWidget {
  const ProfileAvatar({
    this.radius = 20,
    this.profile,
    this.session,
    this.image,
    super.key,
  });

  final double radius;
  final UserProfile? profile;
  final SessionController? session;
  final Uint8List? image;

  @override
  Widget build(BuildContext context) {
    final user = profile;
    final network = session;
    if (image != null ||
        user == null ||
        user.avatarId == null ||
        network == null) {
      return _circle(image);
    }
    return FutureBuilder<Uint8List?>(
      key: ValueKey((user.id, user.avatarId)),
      future: network.avatarFor(user),
      builder: (context, snapshot) => _circle(snapshot.data),
    );
  }

  Widget _circle(Uint8List? bytes) => CircleAvatar(
    radius: radius,
    backgroundColor: const Color(0xffe6e8eb),
    foregroundColor: const Color(0xff757b84),
    foregroundImage: bytes == null ? null : MemoryImage(bytes),
    onForegroundImageError: bytes == null ? null : (_, _) {},
    child: Icon(Icons.person, size: radius * 1.45),
  );
}

import 'dart:async';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:image_picker/image_picker.dart';
import 'package:material_ui/material_ui.dart';

import 'chat_models.dart';
import 'netconnect_theme.dart';
import 'profile_avatar.dart';
import 'recovery_dialog.dart';
import 'session.dart';

class ProfilePage extends StatefulWidget {
  const ProfilePage({
    required this.profile,
    required this.session,
    required this.onBack,
    required this.onSave,
    super.key,
  });

  final UserProfile profile;
  final SessionController session;
  final VoidCallback onBack;
  final ValueChanged<UserProfile> onSave;

  @override
  State<ProfilePage> createState() => _ProfilePageState();
}

class _ProfilePageState extends State<ProfilePage> {
  final _form = GlobalKey<FormState>();
  final _picker = ImagePicker();
  late final _name = TextEditingController(text: widget.profile.displayName);
  Uint8List? _image;
  bool _replaceAvatar = false;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    if (defaultTargetPlatform == TargetPlatform.android) {
      unawaited(_resumePhoto());
    }
  }

  Future<void> _resumePhoto() async {
    try {
      final result = await _picker.retrieveLostData();
      if (result.file case final file?
          when mounted && !_busy && !_replaceAvatar) {
        await _selectPhoto(() async => file);
      }
    } on Exception {
      // Reopening the editor still allows a new photo to be selected.
    }
  }

  Future<void> _selectPhoto(Future<XFile?> Function() pick) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final file = await pick();
      if (file == null || !mounted) return;
      final image = await _avatarThumbnail(file);
      if (!mounted) return;
      setState(() {
        _replaceAvatar = true;
        _image = image;
      });
    } on Object {
      if (mounted) {
        setState(() => _error = 'Foto tidak bisa dibuka. Pilih foto lain.');
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _save() async {
    if (_busy || !_form.currentState!.validate()) return;
    FocusScope.of(context).unfocus();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final profile = await widget.session.updateProfile(
        _name.text.trim(),
        replaceAvatar: _replaceAvatar,
        avatar: _image,
      );
      if (mounted) widget.onSave(profile);
    } on SessionApiException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final hasPhoto = _replaceAvatar
        ? _image != null
        : widget.profile.avatarId != null;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Edit profil'),
        leading: BackButton(onPressed: widget.onBack),
      ),
      body: PastelBackground(
        child: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: ListView(
                padding: const EdgeInsets.all(24),
                children: [
                  Center(
                    child: ProfileAvatar(
                      radius: 46,
                      profile: _replaceAvatar ? null : widget.profile,
                      session: widget.session,
                      image: _image,
                    ),
                  ),
                  const SizedBox(height: 10),
                  Wrap(
                    alignment: WrapAlignment.center,
                    spacing: 8,
                    children: [
                      TextButton.icon(
                        onPressed: _busy
                            ? null
                            : () => _selectPhoto(
                                () => _picker.pickImage(
                                  source: ImageSource.gallery,
                                  maxWidth: 384,
                                  maxHeight: 384,
                                  requestFullMetadata: false,
                                ),
                              ),
                        icon: const Icon(Icons.photo_outlined),
                        label: const Text('Pilih foto'),
                      ),
                      if (hasPhoto)
                        TextButton(
                          onPressed: _busy
                              ? null
                              : () => setState(() {
                                  _replaceAvatar = true;
                                  _image = null;
                                }),
                          child: const Text('Hapus foto'),
                        ),
                    ],
                  ),
                  const SizedBox(height: 20),
                  Form(
                    key: _form,
                    child: TextFormField(
                      controller: _name,
                      enabled: !_busy,
                      maxLength: 48,
                      textCapitalization: TextCapitalization.words,
                      textInputAction: TextInputAction.done,
                      decoration: const InputDecoration(
                        labelText: 'Nama tampilan',
                      ),
                      validator: (name) => (name?.length ?? 0) > 48
                          ? 'Maksimal 48 karakter.'
                          : null,
                      onFieldSubmitted: (_) => unawaited(_save()),
                    ),
                  ),
                  Text(
                    '@${widget.profile.username}',
                    style: theme.textTheme.bodyMedium?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                  if (_error case final error?) ...[
                    const SizedBox(height: 12),
                    Text(
                      error,
                      style: TextStyle(color: theme.colorScheme.error),
                    ),
                  ],
                  const SizedBox(height: 24),
                  FilledButton(
                    onPressed: _busy ? null : _save,
                    child: const Text('Simpan profil'),
                  ),
                  TextButton(
                    onPressed: _busy
                        ? null
                        : () => showRecovery(context, widget.session),
                    child: const Text('Kontak pemulihan'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

Future<Uint8List> _avatarThumbnail(XFile file) async {
  if (await file.length() > 4 * 1024 * 1024) {
    throw const FormatException('Foto terlalu besar.');
  }
  final codec = await ui.instantiateImageCodec(await file.readAsBytes());
  try {
    final source = (await codec.getNextFrame()).image;
    try {
      final side = math.min(source.width, source.height).toDouble();
      final recorder = ui.PictureRecorder();
      final canvas = Canvas(recorder);
      canvas.drawImageRect(
        source,
        Rect.fromCenter(
          center: Offset(source.width / 2, source.height / 2),
          width: side,
          height: side,
        ),
        const Rect.fromLTWH(0, 0, 96, 96),
        Paint()..filterQuality = FilterQuality.medium,
      );
      final picture = recorder.endRecording();
      try {
        final thumbnail = await picture.toImage(96, 96);
        try {
          final png = await thumbnail.toByteData(
            format: ui.ImageByteFormat.png,
          );
          if (png == null) {
            throw const FormatException('Foto tidak bisa disimpan.');
          }
          return Uint8List.sublistView(png);
        } finally {
          thumbnail.dispose();
        }
      } finally {
        picture.dispose();
      }
    } finally {
      source.dispose();
    }
  } finally {
    codec.dispose();
  }
}

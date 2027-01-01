import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:netconnect/call_controller.dart';
import 'package:netconnect/chat_models.dart';
import 'package:netconnect/group_call.dart';
import 'package:netconnect/main.dart';
import 'package:netconnect/session.dart';

class _LocalSession extends SessionController {
  _LocalSession(bool administrator) {
    isAdmin = administrator;
    link = LanLink.connected;
  }

  @override
  final account = AccountSession(
    Uri.parse('https://127.0.0.1:3443'),
    'fixture',
    'local-owner',
  );

  @override
  Future<UserProfile> loadProfile() async =>
      const UserProfile(id: 'fixture', username: 'local-owner');

  @override
  Future<List<ChatPeer>> listPeers() async => const [
    ChatPeer(id: 'peer', username: 'local-peer', unreadCount: 2),
  ];

  @override
  Future<Map<String, dynamic>> userStatistics() async => {
    'total': 2,
    'online': 1,
    'active': 2,
    'admins': 1,
    'disabled': 0,
  };
}

void main() {
  for (final isAdmin in [false, true]) {
    testWidgets(
      'floating navigation follows the ${isAdmin ? 'admin' : 'member'} role',
      (tester) async {
        final session = _LocalSession(isAdmin);
        final direct = CallController(session, showMessage: (_) {});
        final groups = GroupCallController(session, () => false, (_) {});
        ThemeMode? selectedTheme;
        await tester.pumpWidget(
          MaterialApp(
            home: ConnectionPage(
              session: session,
              calls: direct,
              groups: groups,
              onThemeChanged: (theme) => selectedTheme = theme,
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.byTooltip('Chats, 2 unread'), findsOneWidget);
        expect(find.text('local-owner'), findsNothing);
        expect(
          find.byTooltip('Performance'),
          isAdmin ? findsOneWidget : findsNothing,
        );
        expect(
          find.byTooltip('Statistics'),
          isAdmin ? findsOneWidget : findsNothing,
        );

        await tester.tap(find.byTooltip('Server connection'));
        await tester.pumpAndSettle();
        expect(find.text('https://127.0.0.1:3443'), findsOneWidget);
        expect(find.text('local-owner'), findsOneWidget);
        expect(find.byTooltip('Reconnect'), findsNothing);
        await tester.tap(find.byTooltip('Hide server details'));
        await tester.pumpAndSettle();
        expect(find.text('https://127.0.0.1:3443'), findsNothing);

        await tester.tap(find.text('Theme'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Dark'));
        await tester.pumpAndSettle();
        expect(selectedTheme, ThemeMode.dark);

        await tester.tap(find.byTooltip('Profile'));
        await tester.pumpAndSettle();
        expect(find.text('Profile'), findsOneWidget);
        expect(find.text('Display name'), findsOneWidget);
        expect(find.text('Choose photo'), findsOneWidget);
        expect(find.text('Save profile'), findsOneWidget);

        if (isAdmin) {
          await tester.tap(find.byTooltip('Statistics'));
          await tester.pumpAndSettle();
          expect(find.text('Total accounts'), findsOneWidget);
        }
        await tester.pumpWidget(const SizedBox());
        groups.dispose();
        direct.dispose();
        session.dispose();
      },
    );
  }
}

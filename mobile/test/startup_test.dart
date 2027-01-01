import 'dart:io';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:netconnect/main.dart';

void main() {
  testWidgets('restores the saved mobile theme', (tester) async {
    FlutterSecureStorage.setMockInitialValues({'netconnect.theme.v1': 'dark'});
    await tester.pumpWidget(const NetConnectApp());
    await tester.pumpAndSettle();
    final app = tester.widget<MaterialApp>(find.byType(MaterialApp));
    expect(app.themeMode, ThemeMode.dark);
  });
  testWidgets('shows sign-in without creating an HTTP client', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    await HttpOverrides.runZoned(
      () async {
        await tester.pumpWidget(const NetConnectApp());
        await tester.pumpAndSettle();

        expect(find.text('NetConnect'), findsOneWidget);
        expect(find.text('Sign in'), findsOneWidget);
      },
      createHttpClient: (_) =>
          throw StateError('HTTP client created at startup'),
    );
  });

  testWidgets(
    'member registration requires an invitation and exposes password recovery',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({});
      await tester.pumpWidget(const NetConnectApp());
      await tester.pumpAndSettle();

      expect(find.text('Create an account'), findsNothing);
      expect(find.text('Forgot your password?'), findsOneWidget);
      await tester.tap(find.text('Join with a code'));
      await tester.pumpAndSettle();
      expect(find.text('Join with an invitation'), findsOneWidget);
      expect(find.text('Invitation code'), findsOneWidget);
    },
  );
}

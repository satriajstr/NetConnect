import 'dart:io';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:netconnect/main.dart';

void main() {
  testWidgets('shows sign-in without creating an HTTP client', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    await HttpOverrides.runZoned(
      () async {
        await tester.pumpWidget(const NetConnectApp());
        await tester.pumpAndSettle();

        expect(find.text('NetConnect'), findsOneWidget);
        expect(find.text('Masuk'), findsOneWidget);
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

      expect(find.text('Buat akun'), findsNothing);
      expect(find.text('Lupa kata sandi?'), findsOneWidget);
      await tester.tap(find.text('Gabung dengan kode'));
      await tester.pumpAndSettle();
      expect(find.text('Gabung dengan undangan'), findsOneWidget);
      expect(find.text('Kode undangan'), findsOneWidget);
    },
  );
}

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
}

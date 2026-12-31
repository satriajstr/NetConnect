import 'package:flutter_test/flutter_test.dart';
import 'package:netconnect/session.dart';

void main() {
  test('accepts a LAN TLS endpoint and normalizes the origin', () {
    expect(
      parseServer(' https://192.168.1.10:3443/ '),
      Uri.parse('https://192.168.1.10:3443'),
    );
    expect(
      parseServer('https://host.example'),
      Uri.parse('https://host.example'),
    );
  });

  test('rejects alternate protocols, credentials and non-origin URLs', () {
    for (final value in [
      'http://192.168.1.10:3443',
      'https://account@192.168.1.10:3443',
      'https://192.168.1.10:3443/session',
      'https://192.168.1.10:3443/?redirect=example',
      'https://192.168.1.10:3443/#chat',
      'https://192.168.1.10:65536',
      'https://',
    ]) {
      expect(parseServer(value), isNull, reason: value);
    }
  });
}

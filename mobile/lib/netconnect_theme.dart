import 'package:material_ui/material_ui.dart';

ThemeData netConnectTheme() {
  final colors = ColorScheme.fromSeed(seedColor: const Color(0xff08796c))
      .copyWith(
        primary: const Color(0xff00675c),
        primaryContainer: const Color(0xffd6f2e7),
        onPrimaryContainer: const Color(0xff173e34),
        surface: const Color(0xfff8fbf9),
        surfaceContainerLow: const Color(0xffeef5f1),
        onSurface: const Color(0xff192a25),
        outlineVariant: const Color(0xffdce8e2),
      );
  final fieldBorder = OutlineInputBorder(
    borderRadius: BorderRadius.circular(16),
    borderSide: BorderSide(color: colors.outlineVariant),
  );
  return ThemeData(
    colorScheme: colors,
    scaffoldBackgroundColor: colors.surface,
    appBarTheme: AppBarThemeData(
      elevation: 0,
      scrolledUnderElevation: 0,
      backgroundColor: colors.surface,
      foregroundColor: colors.onSurface,
      titleTextStyle: TextStyle(
        color: colors.onSurface,
        fontSize: 20,
        fontWeight: FontWeight.w600,
      ),
    ),
    cardTheme: const CardThemeData(
      elevation: 0,
      margin: EdgeInsets.zero,
      color: Colors.white,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.all(Radius.circular(20)),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: Colors.white,
      border: fieldBorder,
      enabledBorder: fieldBorder,
      focusedBorder: fieldBorder.copyWith(
        borderSide: BorderSide(color: colors.primary, width: 1.5),
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(minimumSize: const Size(0, 48)),
    ),
  );
}

class PastelBackground extends StatelessWidget {
  const PastelBackground({required this.child, super.key});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          stops: const [0, 0.58, 1],
          colors: [
            const Color(0xffe5f6ef),
            colors.surface,
            const Color(0xffedf5f4),
          ],
        ),
      ),
      child: child,
    );
  }
}

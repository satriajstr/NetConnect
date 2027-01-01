import 'package:material_ui/material_ui.dart';

ThemeData netConnectTheme({Brightness brightness = Brightness.light}) {
  final dark = brightness == Brightness.dark;
  final seed = ColorScheme.fromSeed(
    seedColor: const Color(0xff08796c),
    brightness: brightness,
  );
  final colors = dark
      ? seed.copyWith(
          primary: const Color(0xff8bd9c6),
          primaryContainer: const Color(0xff23483e),
          onPrimaryContainer: const Color(0xffd6f2e7),
          surface: const Color(0xff121b17),
          surfaceContainerLow: const Color(0xff19241e),
          surfaceContainer: const Color(0xff202c26),
          onSurface: const Color(0xffe4eee9),
          outlineVariant: const Color(0xff3e5047),
        )
      : seed.copyWith(
          primary: const Color(0xff00675c),
          primaryContainer: const Color(0xffd6f2e7),
          onPrimaryContainer: const Color(0xff173e34),
          surface: const Color(0xfff8fbf9),
          surfaceContainerLow: const Color(0xffeef5f1),
          onSurface: const Color(0xff192a25),
          outlineVariant: const Color(0xffdce8e2),
        );
  final cardColor = dark ? colors.surfaceContainer : Colors.white;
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
    cardTheme: CardThemeData(
      elevation: 0,
      margin: EdgeInsets.zero,
      color: cardColor,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.all(Radius.circular(20)),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: cardColor,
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
    final dark = colors.brightness == Brightness.dark;
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          stops: const [0, 0.58, 1],
          colors: [
            dark ? const Color(0xff1b3229) : const Color(0xffe5f6ef),
            colors.surface,
            dark ? const Color(0xff1a2b2a) : const Color(0xffedf5f4),
          ],
        ),
      ),
      child: child,
    );
  }
}

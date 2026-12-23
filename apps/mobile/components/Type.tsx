import type { Ref } from 'react';
import {
  StyleSheet, Text as RNText, TextInput as RNTextInput, type StyleProp, type TextInputProps, type TextProps, type TextStyle,
} from 'react-native';
import { toWesternDigits } from '@/lib/pure/numbers';
import { font } from '@/lib/theme';

/**
 * The app's Text and TextInput. Use these instead of the ones from 'react-native': text without
 * its own fontFamily renders in Inter at the weight its style asks for.
 *
 * Each Inter weight is a separate font file, so the weight is chosen by family name and
 * `fontWeight` is dropped. Leaving both makes Android embolden an already bold font.
 */
function branded(style: StyleProp<TextStyle>): StyleProp<TextStyle> {
  const flat = StyleSheet.flatten(style) as TextStyle | undefined;
  if (flat?.fontFamily) return style;
  const { fontWeight, ...rest } = flat ?? {};
  return { ...rest, fontFamily: interForWeight(fontWeight) };
}

function interForWeight(weight: TextStyle['fontWeight']): string {
  switch (String(weight)) {
    case '500': return font.bodyMedium;
    case '600': return font.bodySemi;
    case '700':
    case '800':
    case '900':
    case 'bold': return font.bodyBold;
    default: return font.body;
  }
}

/**
 * How far text grows with the phone's text size. Without a limit the largest setting triples it, and
 * names, labels and amounts no longer fit a row. Headings are large already, so they grow less.
 */
function growthLimit(style: StyleProp<TextStyle>): number {
  const size = (StyleSheet.flatten(style) as TextStyle | undefined)?.fontSize ?? 14;
  return size >= 20 ? 1.3 : 1.6;
}

export function Text({ style, ...rest }: TextProps & { ref?: Ref<RNText> }) {
  return <RNText maxFontSizeMultiplier={growthLimit(style)} {...rest} style={branded(style)} />;
}

/** Keyboards used for numbers and dates (`numbers-and-punctuation` is the ordinary keyboard on Android). */
const NUMERIC_KEYBOARDS = new Set(['numeric', 'number-pad', 'decimal-pad', 'phone-pad', 'numbers-and-punctuation']);

/** On a numeric keyboard, Arabic and Persian digits are taken as 0-9, so an Arabic phone can fill in numbers. */
export function TextInput({ style, onChangeText, ...rest }: TextInputProps & { ref?: Ref<RNTextInput> }) {
  const numeric = NUMERIC_KEYBOARDS.has(String(rest.keyboardType));
  return (
    <RNTextInput
      maxFontSizeMultiplier={growthLimit(style)}
      {...rest}
      style={branded(style)}
      onChangeText={numeric && onChangeText ? (value) => onChangeText(toWesternDigits(value)) : onChangeText}
    />
  );
}

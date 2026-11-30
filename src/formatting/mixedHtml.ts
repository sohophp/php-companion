import beautify, { type HTMLBeautifyOptions } from 'js-beautify';
import { phpTokens } from './phpFormat.js';
import type { PhpVersion } from '../php-version/types.js';

export interface HtmlLayoutRequest {
  kind: 'html';
  source: string;
  phpVersion: PhpVersion;
  options: HTMLBeautifyOptions & { wrap_attributes_min_attrs?: number };
}

export function formatMixedHtml({ source, phpVersion, options }: HtmlLayoutRequest): string {
  const original = phpTokens(source, phpVersion);
  if (!original?.some(token => token.kind === 'T_INLINE_HTML' && /<[/!a-z]/iu.test(token.text))
    || original.some(token => !token.enabled || token.kind === 'T_HALT_COMPILER')
    || /<!--\s*@formatter:off\b/iu.test(source)) return source;

  const keep = ['pre', 'textarea', 'script', 'style', 'code', 'samp'];
  const formatted = beautify.html(source, { ...options, templating: ['php'],
    content_unformatted: [...new Set([...keep, ...(options.content_unformatted ?? [])])],
    end_with_newline: /\n$/u.test(source) });
  const parsed = phpTokens(formatted, phpVersion);
  const php = original.filter(token => token.kind !== 'T_INLINE_HTML');
  const next = parsed?.filter(token => token.kind !== 'T_INLINE_HTML');
  // Even a template-aware HTML formatter can misread closing tags in PHP
  // strings or comments. Keep the original unless every PHP token is intact.
  return next?.length === php.length && next.every((token, index) => token.kind === php[index]!.kind
    && token.text === php[index]!.text) ? formatted : source;
}

/* CasualOS is a set of web-based tools designed to facilitate the creation of real-time, multi-user, context-aware interactive experiences.
 *
 * Copyright (c) 2019-2025 Casual Simulation, Inc.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * Converts an HTML document into readable text.
 *
 * Scripts, styles, and comments are dropped. Links keep their URL.
 * The result is plain text with light markdown-style link labels, not a
 * full markdown document.
 *
 * @param html The HTML source.
 */
export function htmlToReadableText(html: string): string {
    let text = html
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<!--[\s\S]*?-->/g, ' ');

    text = text.replace(
        /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
        (_match, href: string, label: string) => {
            const labelText = label.replace(/<[^>]+>/g, '').trim();
            return labelText ? `${labelText} (${href})` : href;
        }
    );

    text = text.replace(/<br\s*\/?>/gi, '\n');
    text = text.replace(
        /<\/(p|div|h[1-6]|li|tr|section|article|blockquote|pre)>/gi,
        '\n'
    );
    text = text.replace(/<[^>]+>/g, ' ');
    text = decodeHtmlEntities(text);
    text = text
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
    return text;
}

function decodeHtmlEntities(value: string): string {
    return value.replace(
        /&(#x?[0-9a-f]+|[a-z]+);/gi,
        (entity, body: string) => {
            const named: Record<string, string> = {
                amp: '&',
                lt: '<',
                gt: '>',
                quot: '"',
                apos: "'",
                nbsp: ' ',
            };
            const lower = body.toLowerCase();
            if (named[lower]) {
                return named[lower];
            }
            if (lower.startsWith('#x')) {
                const code = Number.parseInt(lower.slice(2), 16);
                return Number.isFinite(code) ? safeCodePoint(code) : entity;
            }
            if (lower.startsWith('#')) {
                const code = Number.parseInt(lower.slice(1), 10);
                return Number.isFinite(code) ? safeCodePoint(code) : entity;
            }
            return entity;
        }
    );
}

function safeCodePoint(code: number): string {
    if (code <= 0 || code > 0x10ffff) {
        return '';
    }
    try {
        return String.fromCodePoint(code);
    } catch {
        return '';
    }
}

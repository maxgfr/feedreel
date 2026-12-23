import { describe, expect, it } from 'vitest';
import { withoutKeys } from './links';

const secret = 'demo' + 'only';

describe('withoutKeys', () => {
  it.each([
    ['https://site.test/a?token=' + secret, 'https://site.test/a', 'token'],
    ['https://site.test/a?id=12&access_token=' + secret + '&page=2', 'https://site.test/a?id=12&page=2', 'access_token'],
    ['https://site.test/a?apiKey=' + secret + '#top', 'https://site.test/a#top', 'apiKey'],
    ['https://site.test/a?X-Amz-Signature=' + secret, 'https://site.test/a', 'X-Amz-Signature'],
    ['https://site.test/a#access_token=' + secret, 'https://site.test/a', 'access_token'],
    [`https://me:${secret}@site.test/a?id=1`, 'https://site.test/a?id=1', 'user'],
  ])('leaves the key out of %s', (link, expected, name) => {
    expect(withoutKeys(`See ${link} now`)).toEqual({
      text: `See ${expected} now`,
      removed: [{ site: 'site.test', name }],
    });
  });

  it.each([
    'https://site.test/article?id=123&sid=45&lang=fr',
    'https://site.test/?p=1&author=token&keyword=a%20b&monkey=1',
    'https://site.test/a?token=&utm_source=rss',
    'https://site.test/a?#:~:text=secret',
    'https://site.test/@someone/post?x=%E0%A4%A',
    'no link: token=abc',
  ])('does not touch %s', (text) => {
    expect(withoutKeys(text)).toEqual({ text, removed: [] });
  });
});

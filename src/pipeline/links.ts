/**
 * Links meant for publication: a link of a private feed can carry its reader's key.
 * What a caption shows is public, so what looks like a key is left out of it.
 */
import { domainOf } from '../util';

/** Something left out of a link: never its value, only what the person needs to check it. */
export interface RemovedKey {
  site: string;
  name: string;
}

/**
 * Parameter names that announce a key, once written in lower case without separators
 * (`access_token`, `X-Amz-Signature`, `apiKey`). Not `id`, `sid`, `code` or `hash`: many
 * sites name their articles with them.
 */
const KEY_NAME =
  /(?:token|secret|password|passwd|credentials?|signature|sess(?:ion)?id|(?:api|access|auth|private|user|rss|feed|share|subscription)key)$|^(?:key|pwd|pass|auth|authkey|authorization|sig|jwt)$/;

function announcesKey(parameter: string): boolean {
  const [name = '', value = ''] = parameter.split(/=(.*)/s);
  return value !== '' && KEY_NAME.test(readable(name).toLowerCase().replace(/[^a-z0-9]/g, ''));
}

/** Decoded name of a parameter, or the name as written if it cannot be decoded. */
function readable(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** The link without what looks like a key. Otherwise unchanged, character for character. */
function publicLink(link: string, removed: RemovedKey[]): string {
  const site = domainOf(link);
  const clean = (part: string): string =>
    part
      .split('&')
      .filter((parameter) => {
        if (!announcesKey(parameter)) return true;
        removed.push({ site, name: readable(parameter.split('=')[0]!) });
        return false;
      })
      .join('&');

  const [, scheme = '', user = '', page = '', query = '', fragment = ''] =
    /^([a-z]+:\/\/)([^/?#]*@)?([^?#]*)(\?[^#]*)?(#.*)?$/is.exec(link) ?? [];
  if (scheme === '') return link;
  if (user !== '') removed.push({ site, name: 'user' });
  const [cleanQuery, cleanFragment] = [clean(query.slice(1)), clean(fragment.slice(1))];
  return (
    scheme +
    page +
    // As written if nothing was removed: a lone "?" stays.
    (cleanQuery === query.slice(1) ? query : cleanQuery && `?${cleanQuery}`) +
    (cleanFragment === fragment.slice(1) ? fragment : cleanFragment && `#${cleanFragment}`)
  );
}

/** Leaves the keys out of every link of a text, and says which ones. PURE. */
export function withoutKeys(text: string): { text: string; removed: RemovedKey[] } {
  const removed: RemovedKey[] = [];
  return { text: text.replace(/https?:\/\/[^\s<>"]+/gi, (link) => publicLink(link, removed)), removed };
}

// domutils 3 has unpatched advisories, and cheerio 1.2 (pulled in by WebdriverIO) has no release that
// supports domutils 4. This is domutils 4 plus the domhandler re-exports that version 4 dropped.
// Remove it, and the "domutils" entries in package.json, once cheerio depends on domutils 4 itself.
export * from 'domutils-patched';
export { isTag, isCDATA, isText, isComment, isDocument, hasChildren } from 'domhandler';

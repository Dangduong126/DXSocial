const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../lib/fbkit.js'), 'utf8');
const helpers = source.slice(source.indexOf('  function canonicalPostUrl('), source.indexOf('  async function post('));
function harness() {
  const articles = [], calls = [];
  const context = {
    URL, Set,
    location: { href: 'https://www.facebook.com/groups/123/', pathname: '/groups/123/' },
    document: { querySelectorAll: () => articles, contains: article => articles.includes(article) },
    norm: s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase(),
    visible: () => true, enabled: b => !!b && !b.disabled,
    labelOf: b => b.label.toLowerCase(),
    click: b => { calls.push('like'); b.pressed = true; b.label = 'Bỏ thích'; },
    waitFor: async fn => fn(),
    reportProgress: () => {},
    comment: async args => { calls.push({ action: 'comment', ...args }); return {ok: true}; },
  };
  vm.createContext(context); vm.runInContext(helpers, context);
  function article(id, text='Nội dung mới', author='Mai', group='123') {
    const node = { innerText: `${author}\n${text}`, getAttribute: () => '', buttons: [] };
    const anchor = { href: `https://www.facebook.com/groups/${group}/posts/${id}/?__cft__=tracking`, closest: () => node };
    const authorLink = { textContent: author, closest: () => node };
    node.querySelectorAll = selector => selector === 'a[href]' ? [anchor] : selector.startsWith('h2') ? [authorLink] : node.buttons;
    articles.push(node); return node;
  }
  function button(node, liked=false) {
    const b = {label: liked ? 'Bỏ thích' : 'Thích', pressed: liked, closest: () => node,
      getAttribute: name => name === 'aria-pressed' ? String(b.pressed) : ''};
    node.buttons.push(b); return b;
  }
  return { context, articles, calls, article, button };
}

test('post links are canonicalized and comment/external links rejected', () => {
  const {context:c}=harness();
  assert.equal(c.canonicalPostUrl('/groups/123/permalink/456/?ref=share'), 'https://www.facebook.com/groups/123/posts/456/');
  assert.equal(c.canonicalPostUrl('/groups/123/posts/456/?comment_id=1'),'');
  assert.equal(c.canonicalPostUrl('https://evil.com/groups/123/posts/456/'),'');
  assert.equal(c.canonicalPostUrl('/photo.php?fbid=456'),'');
});

test('new post matching excludes old posts, wrong author and other groups', () => {
  const h=harness();
  h.article('old'); h.article('wrong-author','Nội dung mới','Lan'); h.article('other-group','Nội dung mới','Mai','999');
  const fresh=h.article('new');
  const found=h.context.findCreatedPost(new Set(['https://www.facebook.com/groups/123/posts/old/']),'Nội dung mới','Mai');
  assert.equal(found.article,fresh);
});

test('ambiguous matches are skipped; image-only posts still require a known author', () => {
  const h=harness(); h.article('one'); h.article('two');
  assert.equal(h.context.findCreatedPost(new Set(),'Nội dung mới','Mai'),null);
  h.articles.pop();
  assert(h.context.findCreatedPost(new Set(),'','Mai'));
  assert.equal(h.context.findCreatedPost(new Set(),'','Cá nhân'),null);
});

test('both switches off performs no follow-up', async () => {
  const h=harness(); const article=h.article('one');
  const result=await h.context.afterPostActions({created:{article},pending:false,firstComment:'',autoLike:false});
  assert.equal(result.length,0); assert.equal(h.calls.length,0);
});

test('comment and like use only the new article, in that order', async () => {
  const h=harness(); const article=h.article('one'); h.button(article);
  const result=await h.context.afterPostActions({created:{article},pending:false,firstComment:'Thông tin thêm',autoLike:true});
  assert.equal(result.length,2); assert(result.every(r=>r.ok));
  assert.equal(h.calls[0].root,article); assert.equal(h.calls[0].text,'Thông tin thêm');
  assert.equal(h.calls[1],'like');
});

test('switches can be enabled independently', async () => {
  const h=harness(); const article=h.article('one'); h.button(article);
  await h.context.afterPostActions({created:{article},firstComment:'',autoLike:true});
  assert.deepEqual(h.calls,['like']);
  h.calls.length=0;
  await h.context.afterPostActions({created:{article},firstComment:'Xin chào',autoLike:false});
  assert.equal(h.calls.length,1); assert.equal(h.calls[0].action,'comment');
});

test('pending and unconfirmed posts do not receive comments or likes', async () => {
  const h=harness(); const article=h.article('one'); h.button(article);
  for (const input of [{created:{article},pending:true},{created:null,pending:false}]) {
    const result=await h.context.afterPostActions({...input,firstComment:'Hello',autoLike:true});
    assert.equal(result.length,2); assert(result.every(r=>r.skipped && !r.ok));
  }
  assert.equal(h.calls.length,0);
});

test('already liked posts are never toggled off', async () => {
  const h=harness(); const article=h.article('one'); h.button(article,true);
  const result=await h.context.likePost(article);
  assert.equal(result.alreadyLiked,true); assert.equal(h.calls.length,0);
});

test('comment failure is reported separately and does not prevent requested like', async () => {
  const h=harness(); const article=h.article('one'); h.button(article);
  h.context.comment=async()=>({ok:false,error:'Bình luận đã tắt'});
  const result=await h.context.afterPostActions({created:{article},firstComment:'Hello',autoLike:true});
  assert.equal(result[0].ok,false); assert.equal(result[1].ok,true);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dir = path.join(__dirname, '../../main/resources/static/c');
const gallery = readFileSync(path.join(dir, 'index.html'), 'utf8');
const fx = readFileSync(path.join(dir, 'fx.js'), 'utf8');

// Start real fx.js with the ids/classes from the shipped page, not a fixture inventing obsolete controls.
// The browser smoke also verifies the actual layout/stylesheet; this cheap test pins startup in the JS suite.
test('FX initializes on the shipped gallery without a separate density control', () => {
    class Node {
        constructor() {
            this.dataset = {}; this.style = {}; this.children = [];
            const set = new Set();
            this.classList = {
                add:k => set.add(k), remove:k => set.delete(k), contains:k => set.has(k),
                toggle:(k,v) => v ? set.add(k) : set.delete(k)
            };
        }
        addEventListener() {}
        setAttribute() {}
        appendChild(node) { this.children.push(node); }
        prepend(node) { this.children.unshift(node); }
        querySelector(sel) { return sel === 'button[aria-current="true"]' ? {offsetWidth:32, offsetLeft:0} : null; }
    }
    const ids = new Map(), classes = new Map();
    for (const [tag] of gallery.matchAll(/<[a-z][^>]*>/gi)) {
        const node = new Node(), id = tag.match(/\sid="([^"]+)"/)?.[1];
        if (id) ids.set(id,node);
        for (const klass of (tag.match(/\sclass="([^"]+)"/)?.[1] || '').split(' ').filter(Boolean)) classes.set(klass,node);
    }
    const root = new Node(), body = new Node();
    const document = {documentElement:root,body,addEventListener(){},createElement:()=>new Node(),
        querySelector:sel => classes.get(sel.slice(1)) || null, getElementById:id => ids.get(id) || null};
    const window = {GalleryApi:{pieces:new Map(),viewer:document.getElementById('viewer')}};
    class MutationObserver {
        observe(node) { assert.ok(node, 'observer target must exist on the shipped page'); }
    }
    assert.match(gallery, /<script src="fx\.js" defer>/);
    assert.equal(document.querySelector('.density'), null);
    vm.runInNewContext(fx,{window,document,structuredClone,MutationObserver,addEventListener(){},
        getComputedStyle:() => ({getPropertyValue:() => ''})});
    for (const k of ['fx-on','fx-popover','fx-wall','fx-viewer','fx-stack']) assert.ok(root.classList.contains(k), k);
    for (const [target,klass] of [[document.querySelector('.scopes'),'fx-scope-ink'],
        [document.querySelector('.sv-top-right'),'fx-glider'], [document.getElementById('batchbar'),'fx-glider']]) {
        assert.equal(target.children[0].className, klass);
    }
    assert.equal(typeof window.GalleryFx.viewerOpened, 'function');
    assert.equal(typeof window.GalleryFx.startPage, 'function');
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = readFileSync(path.join(__dirname, '../../main/resources/static/c/commands.js'), 'utf8');

function setup(native = false) {
    const doc = {}, location = {}, win = { iaDesktop: native, innerWidth:800,innerHeight:600 };
    class Node {
        constructor(tag) {this.tag=tag;this.children=[];this.dataset={};this.style={};this.attr={};this.listeners={};}
        set textContent(v) {this.children=[];this.text=v;}
        get textContent() {return this.text;}
        setAttribute(k,v) {this.attr[k]=v;}
        getAttribute(k) {return this.attr[k];}
        addEventListener(k,f) {(this.listeners[k] ||= []).push(f);}
        removeEventListener(k,f) {this.listeners[k]=(this.listeners[k]||[]).filter(x=>x!==f);}
        emit(type,e={}) {for(const fn of this.listeners[type]||[])fn(e);}
        click() {if(!this.disabled)this.emit('click');}
        closest() {return this.typing ? this : null;}
        focus() {doc.activeElement=this;this.emit('focus');}
        appendChild(n) {n.parent=this;this.children.push(n);return n;}
        prepend(n) {n.parent=this;this.children.unshift(n);}
        remove() {const a=this.parent.children;a.splice(a.indexOf(this),1);}
        contains(node) {return this===node || this.children.some(n=>n.contains(node));}
        getBoundingClientRect(){return {left:700,bottom:550};}
        get offsetWidth(){return 240;}
        get offsetHeight(){return 160;}
    }
    Object.assign(doc,{body:new Node('body'), createElement:t=>new Node(t),documentElement:{clientWidth:800},
        addEventListener(){},removeEventListener(){}});
    vm.runInNewContext(source,{document:doc,window:win,location,console});
    return {C:win.CCommands,doc,win,location,node:t=>new Node(t)};
}
function ev(key, extra={}) {return {key, preventDefault(){this.prevented=true;},stopPropagation(){this.stopped=true;},...extra};}

test('one action id serves a button and shortcut; execute and dispatch both check current state',()=>{
    const {C,node}=setup(), b=node('button'),ctx={scene:'gallery',ready:false};const calls=[];
    C.register('demo.select','选择','gallery',()=>calls.push(1),{keys:['J'],enabled:c=>c.ready});
    C.bind(b,'demo.select',()=>ctx);
    b.click();assert.equal(C.dispatch(ev('j'),ctx),false);
    ctx.ready=true;b.click();assert.equal(C.dispatch(ev('j'),ctx),true);assert.equal(calls.length,2);
    assert.equal(C.execute('demo.select',{scene:'trash',ready:true}),false);
    assert.throws(()=>C.register('demo.select','其他','gallery',()=>{}),/Duplicate/);
    assert.throws(()=>C.register('demo.purge','清理','trash',()=>{}, {danger:true}),/confirmation/);
    assert.throws(()=>C.defineMenu('wrong',['unknown.id']),/Unknown/);
});
test('only WebView2 uses the navigation chords; text entry, composition and modal guards preserve native input',()=>{
    const plain=setup(), native=setup(true), ctx={scene:'gallery'};
    assert.equal(plain.C.dispatch(ev('1',{ctrlKey:true}),ctx),false);
    for(const key of [{isComposing:true},{keyCode:229},{target:Object.assign(native.node('input'),{typing:true})},{altKey:true}])
        assert.equal(native.C.dispatch(ev('2',{ctrlKey:true,...key}),ctx),false);
    assert.equal(native.C.dispatch(ev('2',{ctrlKey:true}),{...ctx,blocked:true}),false);
    const press=ev('2',{ctrlKey:true});assert.equal(native.C.dispatch(press,ctx),true);
    assert.equal(press.prevented,true);assert.equal(native.location.href,'/c/x.html');
});
test('drill-down replaces rows without nesting popovers; back, arrows, tab and top Escape restore focus',()=>{
    const {C,doc,node}=setup(),button=doc.body.appendChild(node('button')),ctx={scene:'viewer'};
    let runs=0; const noop=()=>{};
    C.register('demo.open','打开于','viewer',null,{sub:'child'});
    C.register('demo.disabled','不可用','viewer',noop,{enabled:()=>false});
    C.register('demo.first','第一项','viewer',()=>runs++);
    C.register('demo.last','最后一项','viewer',noop);
    C.defineMenu('child',['demo.disabled','demo.first','demo.last']);C.defineMenu('root',['demo.open','demo.last']);
    C.open('root',button,ctx);const root=doc.body.children.at(-1);
    const key=k=>root.emit('keydown',ev(k));
    assert.equal(doc.activeElement.dataset.command,'demo.open');assert.equal(root.style.left,'556px');
    key('ArrowRight');assert.equal(doc.body.children.at(-1),root);assert.equal(doc.activeElement.dataset.command,'demo.first');
    key('End');assert.equal(doc.activeElement.dataset.command,'demo.last');
    key('Home');assert.match(doc.activeElement.text,/返回/);key('ArrowDown');assert.equal(doc.activeElement.dataset.command,'demo.first');
    key('Escape');assert.equal(C.isOpen(),true);assert.equal(doc.activeElement.dataset.command,'demo.open');
    key('ArrowRight');key(' ');assert.equal(runs,1);assert.equal(C.isOpen(),false);assert.equal(doc.activeElement,button);
    for (const k of ['Escape','Tab']) {C.open('root',button,ctx);doc.body.children.at(-1).emit('keydown',ev(k));
        assert.equal(C.isOpen(),false);assert.equal(doc.activeElement,button);assert.equal(button.attr['aria-expanded'],'false');}
});
test('empty submenus and hidden or unavailable actions cannot run; a chooser and command menu are exclusive',()=>{
    const {C,doc,node,win}=setup(), b=doc.body.appendChild(node('button')), ctx={scene:'gallery'};
    let calls=0,closes=0; win.CFilters={closePicker(){closes++;}};
    C.register('demo.child','打开于','gallery',null,{sub:'sub'});
    C.register('demo.local','文件','gallery',()=>calls++,{visible:()=>false});
    C.register('demo.remote','来源','gallery',()=>calls++,{enabled:()=>false});
    C.register('demo.back','返回','gallery',()=>calls++);
    C.defineMenu('sub',['demo.local','demo.remote']);C.defineMenu('top',['demo.child','demo.back']);
    C.open('top',b,ctx);assert.equal(closes,1);assert.deepEqual(doc.body.children.at(-1).children.map(c=>c.dataset.command),['demo.back']);
    assert.equal(C.execute('demo.local',ctx),false);assert.equal(C.execute('demo.remote',ctx),false);assert.equal(calls,0);
});

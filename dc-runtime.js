/* Minimal standalone runtime for the Moxify page: renders the template with {{holes}}, <sc-for>, <sc-if>,
   on* handlers and ref callbacks, and drives a `class Component extends DCLogic` with setState. */
(function () {
  'use strict';
  var HOLE = /\{\{\s*([^}]*?)\s*\}\}/g;

  function literal(expr) {
    if (expr === 'true') return { v: true };
    if (expr === 'false') return { v: false };
    if (expr === 'null') return { v: null };
    if (/^-?\d+(\.\d+)?$/.test(expr)) return { v: Number(expr) };
    var m = /^(['"])(.*)\1$/.exec(expr);
    if (m) return { v: m[2] };
    return null;
  }
  function lookup(expr, scope) {
    var lit = literal(expr);
    if (lit) return lit.v;
    var parts = expr.split('.'), head = parts[0], cur, s = scope;
    while (s) { if (s.name === head) { cur = s.value; break; } s = s.parent; }
    if (!s) cur = scope.root[head];
    for (var i = 1; i < parts.length && cur != null; i++) cur = cur[parts[i]];
    return cur;
  }
  function interp(str, scope) {
    return str.replace(HOLE, function (_, e) { var v = lookup(e, scope); return v == null || v === false ? '' : String(v); });
  }
  function single(str) { var m = /^\s*\{\{\s*([^}]*?)\s*\}\}\s*$/.exec(str); return m ? m[1] : null; }
  function parseStyle(str) {
    var out = {}, depth = 0, start = 0, decls = [];
    for (var i = 0; i < str.length; i++) {
      var ch = str[i];
      if (ch === '(') depth++; else if (ch === ')') depth--; else if (ch === ';' && depth === 0) { decls.push(str.slice(start, i)); start = i + 1; }
    }
    decls.push(str.slice(start));
    decls.forEach(function (d) {
      var k = d.indexOf(':'); if (k < 0) return;
      var p = d.slice(0, k).trim(), v = d.slice(k + 1).trim(); if (!p) return;
      out[p] = v;
    });
    return out;
  }
  var BOOL_PROPS = { muted: 1, autoplay: 1, loop: 1, playsinline: 1, controls: 1, checked: 1, disabled: 1, hidden: 1, open: 1, selected: 1, required: 1 };

  // ---- compile a live subtree: returns an updater for it
  function Block(nodes, refs) { this.nodes = nodes; this.ups = []; this.refs = refs; }
  Block.prototype.update = function (scope) { for (var i = 0; i < this.ups.length; i++) this.ups[i](scope); };

  function walk(node, blk) {
    if (node.nodeType === 3) {
      if (node.nodeValue.indexOf('{{') >= 0) {
        var tpl = node.nodeValue, last;
        blk.ups.push(function (sc) { var v = interp(tpl, sc); if (v !== last) { node.nodeValue = v; last = v; } });
      }
      return;
    }
    if (node.nodeType !== 1) return;
    var tag = node.localName;
    if (tag === 'sc-for' || tag === 'sc-if') { structural(node, blk, tag); return; }
    var attrs = Array.prototype.slice.call(node.attributes);
    attrs.forEach(function (a) {
      if (a.value.indexOf('{{') < 0) return;
      attrBinding(node, a.name, a.value, blk);
    });
    Array.prototype.slice.call(node.childNodes).forEach(function (c) { walk(c, blk); });
  }

  function attrBinding(el, name, val, blk) {
    if (name.slice(0, 4) === 'dcx-') { el.removeAttribute(name); name = name.slice(4); }
    var lname = name.toLowerCase(), one = single(val);
    if (lname.slice(0, 2) === 'on' && one) {
      el.removeAttribute(name);
      var h = null;
      el.addEventListener(lname.slice(2), function (e) { if (typeof h === 'function') return h(e); });
      blk.ups.push(function (sc) { h = lookup(one, sc); });
      return;
    }
    if (lname === 'ref' && one) {
      el.removeAttribute(name);
      var lastRef;
      blk.ups.push(function (sc) { var f = lookup(one, sc); if (f !== lastRef) { lastRef = f; if (typeof f === 'function') blk.refs.push(function () { f(el); }); } });
      return;
    }
    if (lname === 'style') {
      el.removeAttribute('style');
      var prev = {};
      blk.ups.push(function (sc) {
        var next = parseStyle(interp(val, sc));
        for (var p in prev) if (!(p in next)) el.style.removeProperty(p);
        for (var q in next) {
          if (prev[q] === next[q]) continue;
          var v = next[q], imp = '';
          if (/!important\s*$/.test(v)) { imp = 'important'; v = v.replace(/!important\s*$/, '').trim(); }
          el.style.setProperty(q, v, imp);
        }
        prev = next;
      });
      return;
    }
    if (lname === 'class') {
      var statics = val.replace(HOLE, ' ').split(/\s+/).filter(Boolean), prevT = [];
      blk.ups.push(function (sc) {
        var toks = interp(val, sc).split(/\s+/).filter(Boolean);
        prevT.forEach(function (t) { if (toks.indexOf(t) < 0 && statics.indexOf(t) < 0) el.classList.remove(t); });
        toks.forEach(function (t) { if (!el.classList.contains(t)) el.classList.add(t); });
        prevT = toks;
      });
      return;
    }
    var lastV = {};
    blk.ups.push(function (sc) {
      var v = one ? lookup(one, sc) : interp(val, sc);
      if (v === lastV) return; lastV = v;
      if (v === true || v === false || v == null) {
        if (v === true) el.setAttribute(name, ''); else el.removeAttribute(name);
        if (BOOL_PROPS[lname]) { try { el[lname === 'playsinline' ? 'playsInline' : lname] = v === true; } catch (e) {} }
      } else {
        el.setAttribute(name, String(v));
        if (lname === 'value' && 'value' in el) el.value = String(v);
      }
    });
  }

  function structural(node, blk, tag) {
    var anchor = document.createComment(tag);
    var proto = document.createDocumentFragment();
    while (node.firstChild) proto.appendChild(node.firstChild);
    var listExpr = single(node.getAttribute('list') || ''), asName = node.getAttribute('as') || 'item';
    var valExpr = single(node.getAttribute('value') || '');
    node.parentNode.replaceChild(anchor, node);
    var make = function () {
      var frag = proto.cloneNode(true), nodes = Array.prototype.slice.call(frag.childNodes);
      var b = new Block(nodes, blk.refs);
      nodes.forEach(function (n) { walk(n, b); });
      b.frag = frag;
      return b;
    };
    var insert = function (b, before) { anchor.parentNode.insertBefore(b.frag, before); b.frag = null; };
    var remove = function (b) { b.nodes.forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); }); };
    if (tag === 'sc-if') {
      var inst = null;
      blk.ups.push(function (sc) {
        var on = !!lookup(valExpr, sc);
        if (on) { if (!inst) { inst = make(); inst.update(sc); insert(inst, anchor); } else inst.update(sc); }
        else if (inst) { remove(inst); inst = null; }
      });
      return;
    }
    var insts = [];
    blk.ups.push(function (sc) {
      var list = lookup(listExpr, sc) || [];
      for (var i = 0; i < list.length; i++) {
        var child = { name: asName, value: list[i], parent: sc, root: sc.root };
        if (!insts[i]) { var b = make(); b.update(child); insert(b, anchor); insts[i] = b; }
        else insts[i].update(child);
      }
      while (insts.length > list.length) remove(insts.pop());
    });
  }

  // ---- component host
  function DCLogic(props) { this.props = props || {}; this.state = {}; }
  DCLogic.prototype.setState = function (patch) {
    var p = typeof patch === 'function' ? patch(this.state, this.props) : patch;
    if (p) for (var k in p) this.state[k] = p[k];
    if (this.__host) this.__host.schedule();
  };
  DCLogic.prototype.forceUpdate = function () { if (this.__host) this.__host.schedule(); };

  function mount(opts) {
    var C = opts.Component, inst = new C(opts.props || {});
    inst.state = inst.state || {};
    var refs = [], root = new Block([], refs), pending = false, mounted = false;
    var frag = opts.template.content.cloneNode(true);
    var nodes = Array.prototype.slice.call(frag.childNodes);
    root.nodes = nodes;
    nodes.forEach(function (n) { walk(n, root); });
    var render = function () {
      pending = false;
      var vals = inst.renderVals ? inst.renderVals() || {} : {};
      root.update({ root: vals, parent: null, name: null });
      if (!mounted) opts.target.appendChild(frag);
      var r = refs.splice(0); r.forEach(function (f) { f(); });
      if (!mounted) { mounted = true; if (inst.componentDidMount) inst.componentDidMount(); }
      else if (inst.componentDidUpdate) inst.componentDidUpdate();
    };
    inst.__host = { schedule: function () { if (pending || !mounted) { if (!mounted) pending = true; return; } pending = true; Promise.resolve().then(render); } };
    render();
    if (pending) { pending = true; Promise.resolve().then(render); }
    window.addEventListener('pagehide', function () { if (inst.componentWillUnmount) try { inst.componentWillUnmount(); } catch (e) {} });
    return inst;
  }
  window.DCLogic = DCLogic;
  window.DCMount = mount;
})();

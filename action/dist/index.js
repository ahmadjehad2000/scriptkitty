import { createRequire } from "node:module";
var __commonJS = (cb, mod) => () => (mod || cb((mod = { exports: {} }).exports, mod), mod.exports);
var __require = /* @__PURE__ */ createRequire(import.meta.url);

// node_modules/yaml/dist/nodes/identity.js
var require_identity = __commonJS(function(exports) {
  var ALIAS = Symbol.for("yaml.alias"), DOC = Symbol.for("yaml.document"), MAP = Symbol.for("yaml.map"), PAIR = Symbol.for("yaml.pair"), SCALAR = Symbol.for("yaml.scalar"), SEQ = Symbol.for("yaml.seq"), NODE_TYPE = Symbol.for("yaml.node.type"), isAlias = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === ALIAS, isDocument = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === DOC, isMap = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === MAP, isPair = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === PAIR, isScalar = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === SCALAR, isSeq = (node) => !!node && typeof node === "object" && node[NODE_TYPE] === SEQ;
  function isCollection(node) {
    if (node && typeof node === "object")
      switch (node[NODE_TYPE]) {
        case MAP:
        case SEQ:
          return !0;
      }
    return !1;
  }
  function isNode(node) {
    if (node && typeof node === "object")
      switch (node[NODE_TYPE]) {
        case ALIAS:
        case MAP:
        case SCALAR:
        case SEQ:
          return !0;
      }
    return !1;
  }
  var hasAnchor = (node) => (isScalar(node) || isCollection(node)) && !!node.anchor;
  exports.ALIAS = ALIAS;
  exports.DOC = DOC;
  exports.MAP = MAP;
  exports.NODE_TYPE = NODE_TYPE;
  exports.PAIR = PAIR;
  exports.SCALAR = SCALAR;
  exports.SEQ = SEQ;
  exports.hasAnchor = hasAnchor;
  exports.isAlias = isAlias;
  exports.isCollection = isCollection;
  exports.isDocument = isDocument;
  exports.isMap = isMap;
  exports.isNode = isNode;
  exports.isPair = isPair;
  exports.isScalar = isScalar;
  exports.isSeq = isSeq;
});

// node_modules/yaml/dist/visit.js
var require_visit = __commonJS(function(exports) {
  var identity = require_identity(), BREAK = Symbol("break visit"), SKIP = Symbol("skip children"), REMOVE = Symbol("remove node");
  function visit(node, visitor) {
    let visitor_ = initVisitor(visitor);
    if (identity.isDocument(node)) {
      if (visit_(null, node.contents, visitor_, Object.freeze([node])) === REMOVE)
        node.contents = null;
    } else
      visit_(null, node, visitor_, Object.freeze([]));
  }
  visit.BREAK = BREAK;
  visit.SKIP = SKIP;
  visit.REMOVE = REMOVE;
  function visit_(key, node, visitor, path) {
    let ctrl = callVisitor(key, node, visitor, path);
    if (identity.isNode(ctrl) || identity.isPair(ctrl))
      return replaceNode(key, path, ctrl), visit_(key, ctrl, visitor, path);
    if (typeof ctrl !== "symbol") {
      if (identity.isCollection(node)) {
        path = Object.freeze(path.concat(node));
        for (let i = 0;i < node.items.length; ++i) {
          let ci = visit_(i, node.items[i], visitor, path);
          if (typeof ci === "number")
            i = ci - 1;
          else if (ci === BREAK)
            return BREAK;
          else if (ci === REMOVE)
            node.items.splice(i, 1), i -= 1;
        }
      } else if (identity.isPair(node)) {
        path = Object.freeze(path.concat(node));
        let ck = visit_("key", node.key, visitor, path);
        if (ck === BREAK)
          return BREAK;
        else if (ck === REMOVE)
          node.key = null;
        let cv = visit_("value", node.value, visitor, path);
        if (cv === BREAK)
          return BREAK;
        else if (cv === REMOVE)
          node.value = null;
      }
    }
    return ctrl;
  }
  async function visitAsync(node, visitor) {
    let visitor_ = initVisitor(visitor);
    if (identity.isDocument(node)) {
      if (await visitAsync_(null, node.contents, visitor_, Object.freeze([node])) === REMOVE)
        node.contents = null;
    } else
      await visitAsync_(null, node, visitor_, Object.freeze([]));
  }
  visitAsync.BREAK = BREAK;
  visitAsync.SKIP = SKIP;
  visitAsync.REMOVE = REMOVE;
  async function visitAsync_(key, node, visitor, path) {
    let ctrl = await callVisitor(key, node, visitor, path);
    if (identity.isNode(ctrl) || identity.isPair(ctrl))
      return replaceNode(key, path, ctrl), visitAsync_(key, ctrl, visitor, path);
    if (typeof ctrl !== "symbol") {
      if (identity.isCollection(node)) {
        path = Object.freeze(path.concat(node));
        for (let i = 0;i < node.items.length; ++i) {
          let ci = await visitAsync_(i, node.items[i], visitor, path);
          if (typeof ci === "number")
            i = ci - 1;
          else if (ci === BREAK)
            return BREAK;
          else if (ci === REMOVE)
            node.items.splice(i, 1), i -= 1;
        }
      } else if (identity.isPair(node)) {
        path = Object.freeze(path.concat(node));
        let ck = await visitAsync_("key", node.key, visitor, path);
        if (ck === BREAK)
          return BREAK;
        else if (ck === REMOVE)
          node.key = null;
        let cv = await visitAsync_("value", node.value, visitor, path);
        if (cv === BREAK)
          return BREAK;
        else if (cv === REMOVE)
          node.value = null;
      }
    }
    return ctrl;
  }
  function initVisitor(visitor) {
    if (typeof visitor === "object" && (visitor.Collection || visitor.Node || visitor.Value))
      return Object.assign({
        Alias: visitor.Node,
        Map: visitor.Node,
        Scalar: visitor.Node,
        Seq: visitor.Node
      }, visitor.Value && {
        Map: visitor.Value,
        Scalar: visitor.Value,
        Seq: visitor.Value
      }, visitor.Collection && {
        Map: visitor.Collection,
        Seq: visitor.Collection
      }, visitor);
    return visitor;
  }
  function callVisitor(key, node, visitor, path) {
    if (typeof visitor === "function")
      return visitor(key, node, path);
    if (identity.isMap(node))
      return visitor.Map?.(key, node, path);
    if (identity.isSeq(node))
      return visitor.Seq?.(key, node, path);
    if (identity.isPair(node))
      return visitor.Pair?.(key, node, path);
    if (identity.isScalar(node))
      return visitor.Scalar?.(key, node, path);
    if (identity.isAlias(node))
      return visitor.Alias?.(key, node, path);
    return;
  }
  function replaceNode(key, path, node) {
    let parent = path[path.length - 1];
    if (identity.isCollection(parent))
      parent.items[key] = node;
    else if (identity.isPair(parent))
      if (key === "key")
        parent.key = node;
      else
        parent.value = node;
    else if (identity.isDocument(parent))
      parent.contents = node;
    else {
      let pt = identity.isAlias(parent) ? "alias" : "scalar";
      throw Error(`Cannot replace node with ${pt} parent`);
    }
  }
  exports.visit = visit;
  exports.visitAsync = visitAsync;
});

// node_modules/yaml/dist/doc/directives.js
var require_directives = __commonJS(function(exports) {
  var identity = require_identity(), visit = require_visit(), escapeChars = {
    "!": "%21",
    ",": "%2C",
    "[": "%5B",
    "]": "%5D",
    "{": "%7B",
    "}": "%7D"
  }, escapeTagName = (tn) => tn.replace(/[!,[\]{}]/g, (ch) => escapeChars[ch]);

  class Directives {
    constructor(yaml, tags) {
      this.docStart = null, this.docEnd = !1, this.yaml = Object.assign({}, Directives.defaultYaml, yaml), this.tags = Object.assign({}, Directives.defaultTags, tags);
    }
    clone() {
      let copy = new Directives(this.yaml, this.tags);
      return copy.docStart = this.docStart, copy;
    }
    atDocument() {
      let res = new Directives(this.yaml, this.tags);
      switch (this.yaml.version) {
        case "1.1":
          this.atNextDocument = !0;
          break;
        case "1.2":
          this.atNextDocument = !1, this.yaml = {
            explicit: Directives.defaultYaml.explicit,
            version: "1.2"
          }, this.tags = Object.assign({}, Directives.defaultTags);
          break;
      }
      return res;
    }
    add(line, onError) {
      if (this.atNextDocument)
        this.yaml = { explicit: Directives.defaultYaml.explicit, version: "1.1" }, this.tags = Object.assign({}, Directives.defaultTags), this.atNextDocument = !1;
      let parts = line.trim().split(/[ \t]+/), name = parts.shift();
      switch (name) {
        case "%TAG": {
          if (parts.length !== 2) {
            if (onError(0, "%TAG directive should contain exactly two parts"), parts.length < 2)
              return !1;
          }
          let [handle, prefix] = parts;
          return this.tags[handle] = prefix, !0;
        }
        case "%YAML": {
          if (this.yaml.explicit = !0, parts.length !== 1)
            return onError(0, "%YAML directive should contain exactly one part"), !1;
          let [version] = parts;
          if (version === "1.1" || version === "1.2")
            return this.yaml.version = version, !0;
          else {
            let isValid = /^\d+\.\d+$/.test(version);
            return onError(6, `Unsupported YAML version ${version}`, isValid), !1;
          }
        }
        default:
          return onError(0, `Unknown directive ${name}`, !0), !1;
      }
    }
    tagName(source, onError) {
      if (source === "!")
        return "!";
      if (source[0] !== "!")
        return onError(`Not a valid tag: ${source}`), null;
      if (source[1] === "<") {
        let verbatim = source.slice(2, -1);
        if (verbatim === "!" || verbatim === "!!")
          return onError(`Verbatim tags aren't resolved, so ${source} is invalid.`), null;
        if (source[source.length - 1] !== ">")
          onError("Verbatim tags must end with a >");
        return verbatim;
      }
      let [, handle, suffix] = source.match(/^(.*!)([^!]*)$/s);
      if (!suffix)
        onError(`The ${source} tag has no suffix`);
      let prefix = this.tags[handle];
      if (prefix)
        try {
          return prefix + decodeURIComponent(suffix);
        } catch (error) {
          return onError(String(error)), null;
        }
      if (handle === "!")
        return source;
      return onError(`Could not resolve tag: ${source}`), null;
    }
    tagString(tag) {
      for (let [handle, prefix] of Object.entries(this.tags))
        if (tag.startsWith(prefix))
          return handle + escapeTagName(tag.substring(prefix.length));
      return tag[0] === "!" ? tag : `!<${tag}>`;
    }
    toString(doc) {
      let lines = this.yaml.explicit ? [`%YAML ${this.yaml.version || "1.2"}`] : [], tagEntries = Object.entries(this.tags), tagNames;
      if (doc && tagEntries.length > 0 && identity.isNode(doc.contents)) {
        let tags = {};
        visit.visit(doc.contents, (_key, node) => {
          if (identity.isNode(node) && node.tag)
            tags[node.tag] = !0;
        }), tagNames = Object.keys(tags);
      } else
        tagNames = [];
      for (let [handle, prefix] of tagEntries) {
        if (handle === "!!" && prefix === "tag:yaml.org,2002:")
          continue;
        if (!doc || tagNames.some((tn) => tn.startsWith(prefix)))
          lines.push(`%TAG ${handle} ${prefix}`);
      }
      return lines.join(`
`);
    }
  }
  Directives.defaultYaml = { explicit: !1, version: "1.2" };
  Directives.defaultTags = { "!!": "tag:yaml.org,2002:" };
  exports.Directives = Directives;
});

// node_modules/yaml/dist/doc/anchors.js
var require_anchors = __commonJS(function(exports) {
  var identity = require_identity(), visit = require_visit();
  function anchorIsValid(anchor) {
    if (/[\x00-\x19\s,[\]{}]/.test(anchor)) {
      let msg = `Anchor must not contain whitespace or control characters: ${JSON.stringify(anchor)}`;
      throw Error(msg);
    }
    return !0;
  }
  function anchorNames(root) {
    let anchors = /* @__PURE__ */ new Set;
    return visit.visit(root, {
      Value(_key, node) {
        if (node.anchor)
          anchors.add(node.anchor);
      }
    }), anchors;
  }
  function findNewAnchor(prefix, exclude) {
    for (let i = 1;; ++i) {
      let name = `${prefix}${i}`;
      if (!exclude.has(name))
        return name;
    }
  }
  function createNodeAnchors(doc, prefix) {
    let aliasObjects = [], sourceObjects = /* @__PURE__ */ new Map, prevAnchors = null;
    return {
      onAnchor: (source) => {
        aliasObjects.push(source), prevAnchors ?? (prevAnchors = anchorNames(doc));
        let anchor = findNewAnchor(prefix, prevAnchors);
        return prevAnchors.add(anchor), anchor;
      },
      setAnchors: () => {
        for (let source of aliasObjects) {
          let ref = sourceObjects.get(source);
          if (typeof ref === "object" && ref.anchor && (identity.isScalar(ref.node) || identity.isCollection(ref.node)))
            ref.node.anchor = ref.anchor;
          else {
            let error = Error("Failed to resolve repeated object (this should not happen)");
            throw error.source = source, error;
          }
        }
      },
      sourceObjects
    };
  }
  exports.anchorIsValid = anchorIsValid;
  exports.anchorNames = anchorNames;
  exports.createNodeAnchors = createNodeAnchors;
  exports.findNewAnchor = findNewAnchor;
});

// node_modules/yaml/dist/doc/applyReviver.js
var require_applyReviver = __commonJS(function(exports) {
  function applyReviver(reviver, obj, key, val) {
    if (val && typeof val === "object")
      if (Array.isArray(val))
        for (let i = 0, len = val.length;i < len; ++i) {
          let v0 = val[i], v1 = applyReviver(reviver, val, String(i), v0);
          if (v1 === void 0)
            delete val[i];
          else if (v1 !== v0)
            val[i] = v1;
        }
      else if (val instanceof Map)
        for (let k of Array.from(val.keys())) {
          let v0 = val.get(k), v1 = applyReviver(reviver, val, k, v0);
          if (v1 === void 0)
            val.delete(k);
          else if (v1 !== v0)
            val.set(k, v1);
        }
      else if (val instanceof Set)
        for (let v0 of Array.from(val)) {
          let v1 = applyReviver(reviver, val, v0, v0);
          if (v1 === void 0)
            val.delete(v0);
          else if (v1 !== v0)
            val.delete(v0), val.add(v1);
        }
      else
        for (let [k, v0] of Object.entries(val)) {
          let v1 = applyReviver(reviver, val, k, v0);
          if (v1 === void 0)
            delete val[k];
          else if (v1 !== v0)
            val[k] = v1;
        }
    return reviver.call(obj, key, val);
  }
  exports.applyReviver = applyReviver;
});

// node_modules/yaml/dist/nodes/toJS.js
var require_toJS = __commonJS(function(exports) {
  var identity = require_identity();
  function toJS(value, arg, ctx) {
    if (Array.isArray(value))
      return value.map((v, i) => toJS(v, String(i), ctx));
    if (value && typeof value.toJSON === "function") {
      if (!ctx || !identity.hasAnchor(value))
        return value.toJSON(arg, ctx);
      let data = { aliasCount: 0, count: 1, res: void 0 };
      ctx.anchors.set(value, data), ctx.onCreate = (res) => {
        data.res = res, delete ctx.onCreate;
      };
      let res = value.toJSON(arg, ctx);
      if (ctx.onCreate)
        ctx.onCreate(res);
      return res;
    }
    if (typeof value === "bigint" && !ctx?.keep)
      return Number(value);
    return value;
  }
  exports.toJS = toJS;
});

// node_modules/yaml/dist/nodes/Node.js
var require_Node = __commonJS(function(exports) {
  var applyReviver = require_applyReviver(), identity = require_identity(), toJS = require_toJS();

  class NodeBase {
    constructor(type) {
      Object.defineProperty(this, identity.NODE_TYPE, { value: type });
    }
    clone() {
      let copy = Object.create(Object.getPrototypeOf(this), Object.getOwnPropertyDescriptors(this));
      if (this.range)
        copy.range = this.range.slice();
      return copy;
    }
    toJS(doc, { mapAsMap, maxAliasCount, onAnchor, reviver } = {}) {
      if (!identity.isDocument(doc))
        throw TypeError("A document argument is required");
      let ctx = {
        anchors: /* @__PURE__ */ new Map,
        doc,
        keep: !0,
        mapAsMap: mapAsMap === !0,
        mapKeyWarned: !1,
        maxAliasCount: typeof maxAliasCount === "number" ? maxAliasCount : 100
      }, res = toJS.toJS(this, "", ctx);
      if (typeof onAnchor === "function")
        for (let { count, res } of ctx.anchors.values())
          onAnchor(res, count);
      return typeof reviver === "function" ? applyReviver.applyReviver(reviver, { "": res }, "", res) : res;
    }
  }
  exports.NodeBase = NodeBase;
});

// node_modules/yaml/dist/nodes/Alias.js
var require_Alias = __commonJS(function(exports) {
  var anchors = require_anchors(), visit = require_visit(), identity = require_identity(), Node = require_Node(), toJS = require_toJS();

  class Alias extends Node.NodeBase {
    constructor(source) {
      super(identity.ALIAS);
      this.source = source, Object.defineProperty(this, "tag", {
        set() {
          throw Error("Alias nodes cannot have tags");
        }
      });
    }
    resolve(doc, ctx) {
      if (ctx?.maxAliasCount === 0)
        throw ReferenceError("Alias resolution is disabled");
      let nodes;
      if (ctx?.aliasResolveCache)
        nodes = ctx.aliasResolveCache;
      else if (nodes = [], visit.visit(doc, {
        Node: (_key, node) => {
          if (identity.isAlias(node) || identity.hasAnchor(node))
            nodes.push(node);
        }
      }), ctx)
        ctx.aliasResolveCache = nodes;
      let found = void 0;
      for (let node of nodes) {
        if (node === this)
          break;
        if (node.anchor === this.source)
          found = node;
      }
      if (found && ctx) {
        let { anchors, doc, maxAliasCount } = ctx, data = anchors.get(found);
        if (!data)
          toJS.toJS(found, null, ctx), data = anchors.get(found);
        if (data?.res === void 0)
          throw ReferenceError("This should not happen: Alias anchor was not resolved?");
        if (maxAliasCount >= 0) {
          if (data.count += 1, data.aliasCount === 0)
            data.aliasCount = getAliasCount(doc, found, anchors);
          if (data.count * data.aliasCount > maxAliasCount)
            throw ReferenceError("Excessive alias count indicates a resource exhaustion attack");
        }
      }
      return found;
    }
    toJSON(_arg, ctx) {
      if (!ctx)
        return { source: this.source };
      let source = this.resolve(ctx.doc, ctx);
      if (!source) {
        let msg = `Unresolved alias (the anchor must be set before the alias): ${this.source}`;
        throw ReferenceError(msg);
      }
      return ctx.anchors.get(source).res;
    }
    toString(ctx, _onComment, _onChompKeep) {
      let src = `*${this.source}`;
      if (ctx) {
        if (anchors.anchorIsValid(this.source), ctx.options.verifyAliasOrder && !ctx.anchors.has(this.source)) {
          let msg = `Unresolved alias (the anchor must be set before the alias): ${this.source}`;
          throw Error(msg);
        }
        if (ctx.implicitKey)
          return `${src} `;
      }
      return src;
    }
  }
  function getAliasCount(doc, node, anchors) {
    if (identity.isAlias(node)) {
      let source = node.resolve(doc), anchor = anchors && source && anchors.get(source);
      return anchor ? anchor.count * anchor.aliasCount : 0;
    } else if (identity.isCollection(node)) {
      let count = 0;
      for (let item of node.items) {
        let c = getAliasCount(doc, item, anchors);
        if (c > count)
          count = c;
      }
      return count;
    } else if (identity.isPair(node)) {
      let kc = getAliasCount(doc, node.key, anchors), vc = getAliasCount(doc, node.value, anchors);
      return Math.max(kc, vc);
    }
    return 1;
  }
  exports.Alias = Alias;
});

// node_modules/yaml/dist/nodes/Scalar.js
var require_Scalar = __commonJS(function(exports) {
  var identity = require_identity(), Node = require_Node(), toJS = require_toJS(), isScalarValue = (value) => !value || typeof value !== "function" && typeof value !== "object";

  class Scalar extends Node.NodeBase {
    constructor(value) {
      super(identity.SCALAR);
      this.value = value;
    }
    toJSON(arg, ctx) {
      return ctx?.keep ? this.value : toJS.toJS(this.value, arg, ctx);
    }
    toString() {
      return String(this.value);
    }
  }
  Scalar.BLOCK_FOLDED = "BLOCK_FOLDED";
  Scalar.BLOCK_LITERAL = "BLOCK_LITERAL";
  Scalar.PLAIN = "PLAIN";
  Scalar.QUOTE_DOUBLE = "QUOTE_DOUBLE";
  Scalar.QUOTE_SINGLE = "QUOTE_SINGLE";
  exports.Scalar = Scalar;
  exports.isScalarValue = isScalarValue;
});

// node_modules/yaml/dist/doc/createNode.js
var require_createNode = __commonJS(function(exports) {
  var Alias = require_Alias(), identity = require_identity(), Scalar = require_Scalar(), defaultTagPrefix = "tag:yaml.org,2002:";
  function findTagObject(value, tagName, tags) {
    if (tagName) {
      let match = tags.filter((t) => t.tag === tagName), tagObj = match.find((t) => !t.format) ?? match[0];
      if (!tagObj)
        throw Error(`Tag ${tagName} not found`);
      return tagObj;
    }
    return tags.find((t) => t.identify?.(value) && !t.format);
  }
  function createNode(value, tagName, ctx) {
    if (identity.isDocument(value))
      value = value.contents;
    if (identity.isNode(value))
      return value;
    if (identity.isPair(value)) {
      let map = ctx.schema[identity.MAP].createNode?.(ctx.schema, null, ctx);
      return map.items.push(value), map;
    }
    if (value instanceof String || value instanceof Number || value instanceof Boolean || typeof BigInt < "u" && value instanceof BigInt)
      value = value.valueOf();
    let { aliasDuplicateObjects, onAnchor, onTagObj, schema, sourceObjects } = ctx, ref = void 0;
    if (aliasDuplicateObjects && value && typeof value === "object")
      if (ref = sourceObjects.get(value), ref)
        return ref.anchor ?? (ref.anchor = onAnchor(value)), new Alias.Alias(ref.anchor);
      else
        ref = { anchor: null, node: null }, sourceObjects.set(value, ref);
    if (tagName?.startsWith("!!"))
      tagName = defaultTagPrefix + tagName.slice(2);
    let tagObj = findTagObject(value, tagName, schema.tags);
    if (!tagObj) {
      if (value && typeof value.toJSON === "function")
        value = value.toJSON();
      if (!value || typeof value !== "object") {
        let node = new Scalar.Scalar(value);
        if (ref)
          ref.node = node;
        return node;
      }
      tagObj = value instanceof Map ? schema[identity.MAP] : (Symbol.iterator in Object(value)) ? schema[identity.SEQ] : schema[identity.MAP];
    }
    if (onTagObj)
      onTagObj(tagObj), delete ctx.onTagObj;
    let node = tagObj?.createNode ? tagObj.createNode(ctx.schema, value, ctx) : typeof tagObj?.nodeClass?.from === "function" ? tagObj.nodeClass.from(ctx.schema, value, ctx) : new Scalar.Scalar(value);
    if (tagName)
      node.tag = tagName;
    else if (!tagObj.default)
      node.tag = tagObj.tag;
    if (ref)
      ref.node = node;
    return node;
  }
  exports.createNode = createNode;
});

// node_modules/yaml/dist/nodes/Collection.js
var require_Collection = __commonJS(function(exports) {
  var createNode = require_createNode(), identity = require_identity(), Node = require_Node();
  function collectionFromPath(schema, path, value) {
    let v = value;
    for (let i = path.length - 1;i >= 0; --i) {
      let k = path[i];
      if (typeof k === "number" && Number.isInteger(k) && k >= 0) {
        let a = [];
        a[k] = v, v = a;
      } else
        v = /* @__PURE__ */ new Map([[k, v]]);
    }
    return createNode.createNode(v, void 0, {
      aliasDuplicateObjects: !1,
      keepUndefined: !1,
      onAnchor: () => {
        throw Error("This should not happen, please report a bug.");
      },
      schema,
      sourceObjects: /* @__PURE__ */ new Map
    });
  }
  var isEmptyPath = (path) => path == null || typeof path === "object" && !!path[Symbol.iterator]().next().done;

  class Collection extends Node.NodeBase {
    constructor(type, schema) {
      super(type);
      Object.defineProperty(this, "schema", {
        value: schema,
        configurable: !0,
        enumerable: !1,
        writable: !0
      });
    }
    clone(schema) {
      let copy = Object.create(Object.getPrototypeOf(this), Object.getOwnPropertyDescriptors(this));
      if (schema)
        copy.schema = schema;
      if (copy.items = copy.items.map((it) => identity.isNode(it) || identity.isPair(it) ? it.clone(schema) : it), this.range)
        copy.range = this.range.slice();
      return copy;
    }
    addIn(path, value) {
      if (isEmptyPath(path))
        this.add(value);
      else {
        let [key, ...rest] = path, node = this.get(key, !0);
        if (identity.isCollection(node))
          node.addIn(rest, value);
        else if (node === void 0 && this.schema)
          this.set(key, collectionFromPath(this.schema, rest, value));
        else
          throw Error(`Expected YAML collection at ${key}. Remaining path: ${rest}`);
      }
    }
    deleteIn(path) {
      let [key, ...rest] = path;
      if (rest.length === 0)
        return this.delete(key);
      let node = this.get(key, !0);
      if (identity.isCollection(node))
        return node.deleteIn(rest);
      else
        throw Error(`Expected YAML collection at ${key}. Remaining path: ${rest}`);
    }
    getIn(path, keepScalar) {
      let [key, ...rest] = path, node = this.get(key, !0);
      if (rest.length === 0)
        return !keepScalar && identity.isScalar(node) ? node.value : node;
      else
        return identity.isCollection(node) ? node.getIn(rest, keepScalar) : void 0;
    }
    hasAllNullValues(allowScalar) {
      return this.items.every((node) => {
        if (!identity.isPair(node))
          return !1;
        let n = node.value;
        return n == null || allowScalar && identity.isScalar(n) && n.value == null && !n.commentBefore && !n.comment && !n.tag;
      });
    }
    hasIn(path) {
      let [key, ...rest] = path;
      if (rest.length === 0)
        return this.has(key);
      let node = this.get(key, !0);
      return identity.isCollection(node) ? node.hasIn(rest) : !1;
    }
    setIn(path, value) {
      let [key, ...rest] = path;
      if (rest.length === 0)
        this.set(key, value);
      else {
        let node = this.get(key, !0);
        if (identity.isCollection(node))
          node.setIn(rest, value);
        else if (node === void 0 && this.schema)
          this.set(key, collectionFromPath(this.schema, rest, value));
        else
          throw Error(`Expected YAML collection at ${key}. Remaining path: ${rest}`);
      }
    }
  }
  exports.Collection = Collection;
  exports.collectionFromPath = collectionFromPath;
  exports.isEmptyPath = isEmptyPath;
});

// node_modules/yaml/dist/stringify/stringifyComment.js
var require_stringifyComment = __commonJS(function(exports) {
  var stringifyComment = (str) => str.replace(/^(?!$)(?: $)?/gm, "#");
  function indentComment(comment, indent) {
    if (/^\n+$/.test(comment))
      return comment.substring(1);
    return indent ? comment.replace(/^(?! *$)/gm, indent) : comment;
  }
  var lineComment = (str, indent, comment) => str.endsWith(`
`) ? indentComment(comment, indent) : comment.includes(`
`) ? `
` + indentComment(comment, indent) : (str.endsWith(" ") ? "" : " ") + comment;
  exports.indentComment = indentComment;
  exports.lineComment = lineComment;
  exports.stringifyComment = stringifyComment;
});

// node_modules/yaml/dist/stringify/foldFlowLines.js
var require_foldFlowLines = __commonJS(function(exports) {
  function foldFlowLines(text, indent, mode = "flow", { indentAtStart, lineWidth = 80, minContentWidth = 20, onFold, onOverflow } = {}) {
    if (!lineWidth || lineWidth < 0)
      return text;
    if (lineWidth < minContentWidth)
      minContentWidth = 0;
    let endStep = Math.max(1 + minContentWidth, 1 + lineWidth - indent.length);
    if (text.length <= endStep)
      return text;
    let folds = [], escapedFolds = {}, end = lineWidth - indent.length;
    if (typeof indentAtStart === "number")
      if (indentAtStart > lineWidth - Math.max(2, minContentWidth))
        folds.push(0);
      else
        end = lineWidth - indentAtStart;
    let split = void 0, prev = void 0, overflow = !1, i = -1, escStart = -1, escEnd = -1;
    if (mode === "block") {
      if (i = consumeMoreIndentedLines(text, i, indent.length), i !== -1)
        end = i + endStep;
    }
    for (let ch;ch = text[i += 1]; ) {
      if (mode === "quoted" && ch === "\\") {
        switch (escStart = i, text[i + 1]) {
          case "x":
            i += 3;
            break;
          case "u":
            i += 5;
            break;
          case "U":
            i += 9;
            break;
          default:
            i += 1;
        }
        escEnd = i;
      }
      if (ch === `
`) {
        if (mode === "block")
          i = consumeMoreIndentedLines(text, i, indent.length);
        end = i + indent.length + endStep, split = void 0;
      } else {
        if (ch === " " && prev && prev !== " " && prev !== `
` && prev !== "\t") {
          let next = text[i + 1];
          if (next && next !== " " && next !== `
` && next !== "\t")
            split = i;
        }
        if (i >= end)
          if (split)
            folds.push(split), end = split + endStep, split = void 0;
          else if (mode === "quoted") {
            while (prev === " " || prev === "\t")
              prev = ch, ch = text[i += 1], overflow = !0;
            let j = i > escEnd + 1 ? i - 2 : escStart - 1;
            if (escapedFolds[j])
              return text;
            folds.push(j), escapedFolds[j] = !0, end = j + endStep, split = void 0;
          } else
            overflow = !0;
      }
      prev = ch;
    }
    if (overflow && onOverflow)
      onOverflow();
    if (folds.length === 0)
      return text;
    if (onFold)
      onFold();
    let res = text.slice(0, folds[0]);
    for (let i = 0;i < folds.length; ++i) {
      let fold = folds[i], end = folds[i + 1] || text.length;
      if (fold === 0)
        res = `
${indent}${text.slice(0, end)}`;
      else {
        if (mode === "quoted" && escapedFolds[fold])
          res += `${text[fold]}\\`;
        res += `
${indent}${text.slice(fold + 1, end)}`;
      }
    }
    return res;
  }
  function consumeMoreIndentedLines(text, i, indent) {
    let end = i, start = i + 1, ch = text[start];
    while (ch === " " || ch === "\t")
      if (i < start + indent)
        ch = text[++i];
      else {
        do
          ch = text[++i];
        while (ch && ch !== `
`);
        end = i, start = i + 1, ch = text[start];
      }
    return end;
  }
  exports.FOLD_BLOCK = "block";
  exports.FOLD_FLOW = "flow";
  exports.FOLD_QUOTED = "quoted";
  exports.foldFlowLines = foldFlowLines;
});

// node_modules/yaml/dist/stringify/stringifyString.js
var require_stringifyString = __commonJS(function(exports) {
  var Scalar = require_Scalar(), foldFlowLines = require_foldFlowLines(), getFoldOptions = (ctx, isBlock) => ({
    indentAtStart: isBlock ? ctx.indent.length : ctx.indentAtStart,
    lineWidth: ctx.options.lineWidth,
    minContentWidth: ctx.options.minContentWidth
  }), containsDocumentMarker = (str) => /^(%|---|\.\.\.)/m.test(str);
  function lineLengthOverLimit(str, lineWidth, indentLength) {
    if (!lineWidth || lineWidth < 0)
      return !1;
    let limit = lineWidth - indentLength, strLen = str.length;
    if (strLen <= limit)
      return !1;
    for (let i = 0, start = 0;i < strLen; ++i)
      if (str[i] === `
`) {
        if (i - start > limit)
          return !0;
        if (start = i + 1, strLen - start <= limit)
          return !1;
      }
    return !0;
  }
  function doubleQuotedString(value, ctx) {
    let json = JSON.stringify(value);
    if (ctx.options.doubleQuotedAsJSON)
      return json;
    let { implicitKey } = ctx, minMultiLineLength = ctx.options.doubleQuotedMinMultiLineLength, indent = ctx.indent || (containsDocumentMarker(value) ? "  " : ""), str = "", start = 0;
    for (let i = 0, ch = json[i];ch; ch = json[++i]) {
      if (ch === " " && json[i + 1] === "\\" && json[i + 2] === "n")
        str += json.slice(start, i) + "\\ ", i += 1, start = i, ch = "\\";
      if (ch === "\\")
        switch (json[i + 1]) {
          case "u":
            {
              str += json.slice(start, i);
              let code = json.substr(i + 2, 4);
              switch (code) {
                case "0000":
                  str += "\\0";
                  break;
                case "0007":
                  str += "\\a";
                  break;
                case "000b":
                  str += "\\v";
                  break;
                case "001b":
                  str += "\\e";
                  break;
                case "0085":
                  str += "\\N";
                  break;
                case "00a0":
                  str += "\\_";
                  break;
                case "2028":
                  str += "\\L";
                  break;
                case "2029":
                  str += "\\P";
                  break;
                default:
                  if (code.substr(0, 2) === "00")
                    str += "\\x" + code.substr(2);
                  else
                    str += json.substr(i, 6);
              }
              i += 5, start = i + 1;
            }
            break;
          case "n":
            if (implicitKey || json[i + 2] === '"' || json.length < minMultiLineLength)
              i += 1;
            else {
              str += json.slice(start, i) + `

`;
              while (json[i + 2] === "\\" && json[i + 3] === "n" && json[i + 4] !== '"')
                str += `
`, i += 2;
              if (str += indent, json[i + 2] === " ")
                str += "\\";
              i += 1, start = i + 1;
            }
            break;
          default:
            i += 1;
        }
    }
    return str = start ? str + json.slice(start) : json, implicitKey ? str : foldFlowLines.foldFlowLines(str, indent, foldFlowLines.FOLD_QUOTED, getFoldOptions(ctx, !1));
  }
  function singleQuotedString(value, ctx) {
    if (ctx.options.singleQuote === !1 || ctx.implicitKey && value.includes(`
`) || /[ \t]\n|\n[ \t]/.test(value))
      return doubleQuotedString(value, ctx);
    let indent = ctx.indent || (containsDocumentMarker(value) ? "  " : ""), res = "'" + value.replace(/'/g, "''").replace(/\n+/g, `$&
${indent}`) + "'";
    return ctx.implicitKey ? res : foldFlowLines.foldFlowLines(res, indent, foldFlowLines.FOLD_FLOW, getFoldOptions(ctx, !1));
  }
  function quotedString(value, ctx) {
    let { singleQuote } = ctx.options, qs;
    if (singleQuote === !1)
      qs = doubleQuotedString;
    else {
      let hasDouble = value.includes('"'), hasSingle = value.includes("'");
      if (hasDouble && !hasSingle)
        qs = singleQuotedString;
      else if (hasSingle && !hasDouble)
        qs = doubleQuotedString;
      else
        qs = singleQuote ? singleQuotedString : doubleQuotedString;
    }
    return qs(value, ctx);
  }
  var blockEndNewlines;
  try {
    blockEndNewlines = new RegExp(`(^|(?<!
))
+(?!
|$)`, "g");
  } catch {
    blockEndNewlines = /\n+(?!\n|$)/g;
  }
  function blockString({ comment, type, value }, ctx, onComment, onChompKeep) {
    let { blockQuote, commentString, lineWidth } = ctx.options;
    if (!blockQuote || /\n[\t ]+$/.test(value))
      return quotedString(value, ctx);
    let indent = ctx.indent || (ctx.forceBlockIndent || containsDocumentMarker(value) ? "  " : ""), literal = blockQuote === "literal" ? !0 : blockQuote === "folded" || type === Scalar.Scalar.BLOCK_FOLDED ? !1 : type === Scalar.Scalar.BLOCK_LITERAL ? !0 : !lineLengthOverLimit(value, lineWidth, indent.length);
    if (!value)
      return literal ? `|
` : `>
`;
    let chomp, endStart;
    for (endStart = value.length;endStart > 0; --endStart) {
      let ch = value[endStart - 1];
      if (ch !== `
` && ch !== "\t" && ch !== " ")
        break;
    }
    let end = value.substring(endStart), endNlPos = end.indexOf(`
`);
    if (endNlPos === -1)
      chomp = "-";
    else if (value === end || endNlPos !== end.length - 1) {
      if (chomp = "+", onChompKeep)
        onChompKeep();
    } else
      chomp = "";
    if (end) {
      if (value = value.slice(0, -end.length), end[end.length - 1] === `
`)
        end = end.slice(0, -1);
      end = end.replace(blockEndNewlines, `$&${indent}`);
    }
    let startWithSpace = !1, startEnd, startNlPos = -1;
    for (startEnd = 0;startEnd < value.length; ++startEnd) {
      let ch = value[startEnd];
      if (ch === " ")
        startWithSpace = !0;
      else if (ch === `
`)
        startNlPos = startEnd;
      else
        break;
    }
    let start = value.substring(0, startNlPos < startEnd ? startNlPos + 1 : startEnd);
    if (start)
      value = value.substring(start.length), start = start.replace(/\n+/g, `$&${indent}`);
    let header = (startWithSpace ? indent ? "2" : "1" : "") + chomp;
    if (comment) {
      if (header += " " + commentString(comment.replace(/ ?[\r\n]+/g, " ")), onComment)
        onComment();
    }
    if (!literal) {
      let foldedValue = value.replace(/\n+/g, `
$&`).replace(/(?:^|\n)([\t ].*)(?:([\n\t ]*)\n(?![\n\t ]))?/g, "$1$2").replace(/\n+/g, `$&${indent}`), literalFallback = !1, foldOptions = getFoldOptions(ctx, !0);
      if (blockQuote !== "folded" && type !== Scalar.Scalar.BLOCK_FOLDED)
        foldOptions.onOverflow = () => {
          literalFallback = !0;
        };
      let body = foldFlowLines.foldFlowLines(`${start}${foldedValue}${end}`, indent, foldFlowLines.FOLD_BLOCK, foldOptions);
      if (!literalFallback)
        return `>${header}
${indent}${body}`;
    }
    return value = value.replace(/\n+/g, `$&${indent}`), `|${header}
${indent}${start}${value}${end}`;
  }
  function plainString(item, ctx, onComment, onChompKeep) {
    let { type, value } = item, { actualString, implicitKey, indent, indentStep, inFlow } = ctx;
    if (implicitKey && value.includes(`
`) || inFlow && /[[\]{},]/.test(value))
      return quotedString(value, ctx);
    if (/^[\n\t ,[\]{}#&*!|>'"%@`]|^[?-]$|^[?-][ \t]|[\n:][ \t]|[ \t]\n|[\n\t ]#|[\n\t :]$/.test(value))
      return implicitKey || inFlow || !value.includes(`
`) ? quotedString(value, ctx) : blockString(item, ctx, onComment, onChompKeep);
    if (!implicitKey && !inFlow && type !== Scalar.Scalar.PLAIN && value.includes(`
`))
      return blockString(item, ctx, onComment, onChompKeep);
    if (containsDocumentMarker(value)) {
      if (indent === "")
        return ctx.forceBlockIndent = !0, blockString(item, ctx, onComment, onChompKeep);
      else if (implicitKey && indent === indentStep)
        return quotedString(value, ctx);
    }
    let str = value.replace(/\n+/g, `$&
${indent}`);
    if (actualString) {
      let test = (tag) => tag.default && tag.tag !== "tag:yaml.org,2002:str" && tag.test?.test(str), { compat, tags } = ctx.doc.schema;
      if (tags.some(test) || compat?.some(test))
        return quotedString(value, ctx);
    }
    return implicitKey ? str : foldFlowLines.foldFlowLines(str, indent, foldFlowLines.FOLD_FLOW, getFoldOptions(ctx, !1));
  }
  function stringifyString(item, ctx, onComment, onChompKeep) {
    let { implicitKey, inFlow } = ctx, ss = typeof item.value === "string" ? item : Object.assign({}, item, { value: String(item.value) }), { type } = item;
    if (type !== Scalar.Scalar.QUOTE_DOUBLE) {
      if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u{D800}-\u{DFFF}]/u.test(ss.value))
        type = Scalar.Scalar.QUOTE_DOUBLE;
    }
    let _stringify = (_type) => {
      switch (_type) {
        case Scalar.Scalar.BLOCK_FOLDED:
        case Scalar.Scalar.BLOCK_LITERAL:
          return implicitKey || inFlow ? quotedString(ss.value, ctx) : blockString(ss, ctx, onComment, onChompKeep);
        case Scalar.Scalar.QUOTE_DOUBLE:
          return doubleQuotedString(ss.value, ctx);
        case Scalar.Scalar.QUOTE_SINGLE:
          return singleQuotedString(ss.value, ctx);
        case Scalar.Scalar.PLAIN:
          return plainString(ss, ctx, onComment, onChompKeep);
        default:
          return null;
      }
    }, res = _stringify(type);
    if (res === null) {
      let { defaultKeyType, defaultStringType } = ctx.options, t = implicitKey && defaultKeyType || defaultStringType;
      if (res = _stringify(t), res === null)
        throw Error(`Unsupported default string type ${t}`);
    }
    return res;
  }
  exports.stringifyString = stringifyString;
});

// node_modules/yaml/dist/stringify/stringify.js
var require_stringify = __commonJS(function(exports) {
  var anchors = require_anchors(), identity = require_identity(), stringifyComment = require_stringifyComment(), stringifyString = require_stringifyString();
  function createStringifyContext(doc, options) {
    let opt = Object.assign({
      blockQuote: !0,
      commentString: stringifyComment.stringifyComment,
      defaultKeyType: null,
      defaultStringType: "PLAIN",
      directives: null,
      doubleQuotedAsJSON: !1,
      doubleQuotedMinMultiLineLength: 40,
      falseStr: "false",
      flowCollectionPadding: !0,
      indentSeq: !0,
      lineWidth: 80,
      minContentWidth: 20,
      nullStr: "null",
      simpleKeys: !1,
      singleQuote: null,
      trailingComma: !1,
      trueStr: "true",
      verifyAliasOrder: !0
    }, doc.schema.toStringOptions, options), inFlow;
    switch (opt.collectionStyle) {
      case "block":
        inFlow = !1;
        break;
      case "flow":
        inFlow = !0;
        break;
      default:
        inFlow = null;
    }
    return {
      anchors: /* @__PURE__ */ new Set,
      doc,
      flowCollectionPadding: opt.flowCollectionPadding ? " " : "",
      indent: "",
      indentStep: typeof opt.indent === "number" ? " ".repeat(opt.indent) : "  ",
      inFlow,
      options: opt
    };
  }
  function getTagObject(tags, item) {
    if (item.tag) {
      let match = tags.filter((t) => t.tag === item.tag);
      if (match.length > 0)
        return match.find((t) => t.format === item.format) ?? match[0];
    }
    let tagObj = void 0, obj;
    if (identity.isScalar(item)) {
      obj = item.value;
      let match = tags.filter((t) => t.identify?.(obj));
      if (match.length > 1) {
        let testMatch = match.filter((t) => t.test);
        if (testMatch.length > 0)
          match = testMatch;
      }
      tagObj = match.find((t) => t.format === item.format) ?? match.find((t) => !t.format);
    } else
      obj = item, tagObj = tags.find((t) => t.nodeClass && obj instanceof t.nodeClass);
    if (!tagObj) {
      let name = obj?.constructor?.name ?? (obj === null ? "null" : typeof obj);
      throw Error(`Tag not resolved for ${name} value`);
    }
    return tagObj;
  }
  function stringifyProps(node, tagObj, { anchors: anchors$1, doc }) {
    if (!doc.directives)
      return "";
    let props = [], anchor = (identity.isScalar(node) || identity.isCollection(node)) && node.anchor;
    if (anchor && anchors.anchorIsValid(anchor))
      anchors$1.add(anchor), props.push(`&${anchor}`);
    let tag = node.tag ?? (tagObj.default ? null : tagObj.tag);
    if (tag)
      props.push(doc.directives.tagString(tag));
    return props.join(" ");
  }
  function stringify(item, ctx, onComment, onChompKeep) {
    if (identity.isPair(item))
      return item.toString(ctx, onComment, onChompKeep);
    if (identity.isAlias(item)) {
      if (ctx.doc.directives)
        return item.toString(ctx);
      if (ctx.resolvedAliases?.has(item))
        throw TypeError("Cannot stringify circular structure without alias nodes");
      else {
        if (ctx.resolvedAliases)
          ctx.resolvedAliases.add(item);
        else
          ctx.resolvedAliases = /* @__PURE__ */ new Set([item]);
        item = item.resolve(ctx.doc);
      }
    }
    let tagObj = void 0, node = identity.isNode(item) ? item : ctx.doc.createNode(item, { onTagObj: (o) => tagObj = o });
    tagObj ?? (tagObj = getTagObject(ctx.doc.schema.tags, node));
    let props = stringifyProps(node, tagObj, ctx);
    if (props.length > 0)
      ctx.indentAtStart = (ctx.indentAtStart ?? 0) + props.length + 1;
    let str = typeof tagObj.stringify === "function" ? tagObj.stringify(node, ctx, onComment, onChompKeep) : identity.isScalar(node) ? stringifyString.stringifyString(node, ctx, onComment, onChompKeep) : node.toString(ctx, onComment, onChompKeep);
    if (!props)
      return str;
    return identity.isScalar(node) || str[0] === "{" || str[0] === "[" ? `${props} ${str}` : `${props}
${ctx.indent}${str}`;
  }
  exports.createStringifyContext = createStringifyContext;
  exports.stringify = stringify;
});

// node_modules/yaml/dist/stringify/stringifyPair.js
var require_stringifyPair = __commonJS(function(exports) {
  var identity = require_identity(), Scalar = require_Scalar(), stringify = require_stringify(), stringifyComment = require_stringifyComment();
  function stringifyPair({ key, value }, ctx, onComment, onChompKeep) {
    let { allNullValues, doc, indent, indentStep, options: { commentString, indentSeq, simpleKeys } } = ctx, keyComment = identity.isNode(key) && key.comment || null;
    if (simpleKeys) {
      if (keyComment)
        throw Error("With simple keys, key nodes cannot have comments");
      if (identity.isCollection(key) || !identity.isNode(key) && typeof key === "object")
        throw Error("With simple keys, collection cannot be used as a key value");
    }
    let explicitKey = !simpleKeys && (!key || keyComment && value == null && !ctx.inFlow || identity.isCollection(key) || (identity.isScalar(key) ? key.type === Scalar.Scalar.BLOCK_FOLDED || key.type === Scalar.Scalar.BLOCK_LITERAL : typeof key === "object"));
    ctx = Object.assign({}, ctx, {
      allNullValues: !1,
      implicitKey: !explicitKey && (simpleKeys || !allNullValues),
      indent: indent + indentStep
    });
    let keyCommentDone = !1, chompKeep = !1, str = stringify.stringify(key, ctx, () => keyCommentDone = !0, () => chompKeep = !0);
    if (!explicitKey && !ctx.inFlow && str.length > 1024) {
      if (simpleKeys)
        throw Error("With simple keys, single line scalar must not span more than 1024 characters");
      explicitKey = !0;
    }
    if (ctx.inFlow) {
      if (allNullValues || value == null) {
        if (keyCommentDone && onComment)
          onComment();
        return str === "" ? "?" : explicitKey ? `? ${str}` : str;
      }
    } else if (allNullValues && !simpleKeys || value == null && explicitKey) {
      if (str = `? ${str}`, keyComment && !keyCommentDone)
        str += stringifyComment.lineComment(str, ctx.indent, commentString(keyComment));
      else if (chompKeep && onChompKeep)
        onChompKeep();
      return str;
    }
    if (keyCommentDone)
      keyComment = null;
    if (explicitKey) {
      if (keyComment)
        str += stringifyComment.lineComment(str, ctx.indent, commentString(keyComment));
      str = `? ${str}
${indent}:`;
    } else if (str = `${str}:`, keyComment)
      str += stringifyComment.lineComment(str, ctx.indent, commentString(keyComment));
    let vsb, vcb, valueComment;
    if (identity.isNode(value))
      vsb = !!value.spaceBefore, vcb = value.commentBefore, valueComment = value.comment;
    else if (vsb = !1, vcb = null, valueComment = null, value && typeof value === "object")
      value = doc.createNode(value);
    if (ctx.implicitKey = !1, !explicitKey && !keyComment && identity.isScalar(value))
      ctx.indentAtStart = str.length + 1;
    if (chompKeep = !1, !indentSeq && indentStep.length >= 2 && !ctx.inFlow && !explicitKey && identity.isSeq(value) && !value.flow && !value.tag && !value.anchor)
      ctx.indent = ctx.indent.substring(2);
    let valueCommentDone = !1, valueStr = stringify.stringify(value, ctx, () => valueCommentDone = !0, () => chompKeep = !0), ws = " ";
    if (keyComment || vsb || vcb) {
      if (ws = vsb ? `
` : "", vcb) {
        let cs = commentString(vcb);
        ws += `
${stringifyComment.indentComment(cs, ctx.indent)}`;
      }
      if (valueStr === "" && !ctx.inFlow) {
        if (ws === `
` && valueComment)
          ws = `

`;
      } else
        ws += `
${ctx.indent}`;
    } else if (!explicitKey && identity.isCollection(value)) {
      let vs0 = valueStr[0], nl0 = valueStr.indexOf(`
`), hasNewline = nl0 !== -1, flow = ctx.inFlow ?? value.flow ?? value.items.length === 0;
      if (hasNewline || !flow) {
        let hasPropsLine = !1;
        if (hasNewline && (vs0 === "&" || vs0 === "!")) {
          let sp0 = valueStr.indexOf(" ");
          if (vs0 === "&" && sp0 !== -1 && sp0 < nl0 && valueStr[sp0 + 1] === "!")
            sp0 = valueStr.indexOf(" ", sp0 + 1);
          if (sp0 === -1 || nl0 < sp0)
            hasPropsLine = !0;
        }
        if (!hasPropsLine)
          ws = `
${ctx.indent}`;
      }
    } else if (valueStr === "" || valueStr[0] === `
`)
      ws = "";
    if (str += ws + valueStr, ctx.inFlow) {
      if (valueCommentDone && onComment)
        onComment();
    } else if (valueComment && !valueCommentDone)
      str += stringifyComment.lineComment(str, ctx.indent, commentString(valueComment));
    else if (chompKeep && onChompKeep)
      onChompKeep();
    return str;
  }
  exports.stringifyPair = stringifyPair;
});

// node_modules/yaml/dist/log.js
var require_log = __commonJS(function(exports) {
  var node_process = __require("process");
  function debug(logLevel, ...messages) {
    if (logLevel === "debug")
      console.log(...messages);
  }
  function warn(logLevel, warning) {
    if (logLevel === "debug" || logLevel === "warn")
      if (typeof node_process.emitWarning === "function")
        node_process.emitWarning(warning);
      else
        console.warn(warning);
  }
  exports.debug = debug;
  exports.warn = warn;
});

// node_modules/yaml/dist/schema/yaml-1.1/merge.js
var require_merge = __commonJS(function(exports) {
  var identity = require_identity(), Scalar = require_Scalar(), MERGE_KEY = "<<", merge = {
    identify: (value) => value === MERGE_KEY || typeof value === "symbol" && value.description === MERGE_KEY,
    default: "key",
    tag: "tag:yaml.org,2002:merge",
    test: /^<<$/,
    resolve: () => Object.assign(new Scalar.Scalar(Symbol(MERGE_KEY)), {
      addToJSMap: addMergeToJSMap
    }),
    stringify: () => MERGE_KEY
  }, isMergeKey = (ctx, key) => (merge.identify(key) || identity.isScalar(key) && (!key.type || key.type === Scalar.Scalar.PLAIN) && merge.identify(key.value)) && ctx?.doc.schema.tags.some((tag) => tag.tag === merge.tag && tag.default);
  function addMergeToJSMap(ctx, map, value) {
    let source = resolveAliasValue(ctx, value);
    if (identity.isSeq(source))
      for (let it of source.items)
        mergeValue(ctx, map, it);
    else if (Array.isArray(source))
      for (let it of source)
        mergeValue(ctx, map, it);
    else
      mergeValue(ctx, map, source);
  }
  function mergeValue(ctx, map, value) {
    let source = resolveAliasValue(ctx, value);
    if (!identity.isMap(source))
      throw Error("Merge sources must be maps or map aliases");
    let srcMap = source.toJSON(null, ctx, Map);
    for (let [key, value] of srcMap)
      if (map instanceof Map) {
        if (!map.has(key))
          map.set(key, value);
      } else if (map instanceof Set)
        map.add(key);
      else if (!Object.prototype.hasOwnProperty.call(map, key))
        Object.defineProperty(map, key, {
          value,
          writable: !0,
          enumerable: !0,
          configurable: !0
        });
    return map;
  }
  function resolveAliasValue(ctx, value) {
    return ctx && identity.isAlias(value) ? value.resolve(ctx.doc, ctx) : value;
  }
  exports.addMergeToJSMap = addMergeToJSMap;
  exports.isMergeKey = isMergeKey;
  exports.merge = merge;
});

// node_modules/yaml/dist/nodes/addPairToJSMap.js
var require_addPairToJSMap = __commonJS(function(exports) {
  var log = require_log(), merge = require_merge(), stringify = require_stringify(), identity = require_identity(), toJS = require_toJS();
  function addPairToJSMap(ctx, map, { key, value }) {
    if (identity.isNode(key) && key.addToJSMap)
      key.addToJSMap(ctx, map, value);
    else if (merge.isMergeKey(ctx, key))
      merge.addMergeToJSMap(ctx, map, value);
    else {
      let jsKey = toJS.toJS(key, "", ctx);
      if (map instanceof Map)
        map.set(jsKey, toJS.toJS(value, jsKey, ctx));
      else if (map instanceof Set)
        map.add(jsKey);
      else {
        let stringKey = stringifyKey(key, jsKey, ctx), jsValue = toJS.toJS(value, stringKey, ctx);
        if (stringKey in map)
          Object.defineProperty(map, stringKey, {
            value: jsValue,
            writable: !0,
            enumerable: !0,
            configurable: !0
          });
        else
          map[stringKey] = jsValue;
      }
    }
    return map;
  }
  function stringifyKey(key, jsKey, ctx) {
    if (jsKey === null)
      return "";
    if (typeof jsKey !== "object")
      return String(jsKey);
    if (identity.isNode(key) && ctx?.doc) {
      let strCtx = stringify.createStringifyContext(ctx.doc, {});
      strCtx.anchors = /* @__PURE__ */ new Set;
      for (let node of ctx.anchors.keys())
        strCtx.anchors.add(node.anchor);
      strCtx.inFlow = !0, strCtx.inStringifyKey = !0;
      let strKey = key.toString(strCtx);
      if (!ctx.mapKeyWarned) {
        let jsonStr = JSON.stringify(strKey);
        if (jsonStr.length > 40)
          jsonStr = jsonStr.substring(0, 36) + '..."';
        log.warn(ctx.doc.options.logLevel, `Keys with collection values will be stringified due to JS Object restrictions: ${jsonStr}. Set mapAsMap: true to use object keys.`), ctx.mapKeyWarned = !0;
      }
      return strKey;
    }
    return JSON.stringify(jsKey);
  }
  exports.addPairToJSMap = addPairToJSMap;
});

// node_modules/yaml/dist/nodes/Pair.js
var require_Pair = __commonJS(function(exports) {
  var createNode = require_createNode(), stringifyPair = require_stringifyPair(), addPairToJSMap = require_addPairToJSMap(), identity = require_identity();
  function createPair(key, value, ctx) {
    let k = createNode.createNode(key, void 0, ctx), v = createNode.createNode(value, void 0, ctx);
    return new Pair(k, v);
  }

  class Pair {
    constructor(key, value = null) {
      Object.defineProperty(this, identity.NODE_TYPE, { value: identity.PAIR }), this.key = key, this.value = value;
    }
    clone(schema) {
      let { key, value } = this;
      if (identity.isNode(key))
        key = key.clone(schema);
      if (identity.isNode(value))
        value = value.clone(schema);
      return new Pair(key, value);
    }
    toJSON(_, ctx) {
      let pair = ctx?.mapAsMap ? /* @__PURE__ */ new Map : {};
      return addPairToJSMap.addPairToJSMap(ctx, pair, this);
    }
    toString(ctx, onComment, onChompKeep) {
      return ctx?.doc ? stringifyPair.stringifyPair(this, ctx, onComment, onChompKeep) : JSON.stringify(this);
    }
  }
  exports.Pair = Pair;
  exports.createPair = createPair;
});

// node_modules/yaml/dist/stringify/stringifyCollection.js
var require_stringifyCollection = __commonJS(function(exports) {
  var identity = require_identity(), stringify = require_stringify(), stringifyComment = require_stringifyComment();
  function stringifyCollection(collection, ctx, options) {
    return (ctx.inFlow ?? collection.flow ? stringifyFlowCollection : stringifyBlockCollection)(collection, ctx, options);
  }
  function stringifyBlockCollection({ comment, items }, ctx, { blockItemPrefix, flowChars, itemIndent, onChompKeep, onComment }) {
    let { indent, options: { commentString } } = ctx, itemCtx = Object.assign({}, ctx, { indent: itemIndent, type: null }), chompKeep = !1, lines = [];
    for (let i = 0;i < items.length; ++i) {
      let item = items[i], comment = null;
      if (identity.isNode(item)) {
        if (!chompKeep && item.spaceBefore)
          lines.push("");
        if (addCommentBefore(ctx, lines, item.commentBefore, chompKeep), item.comment)
          comment = item.comment;
      } else if (identity.isPair(item)) {
        let ik = identity.isNode(item.key) ? item.key : null;
        if (ik) {
          if (!chompKeep && ik.spaceBefore)
            lines.push("");
          addCommentBefore(ctx, lines, ik.commentBefore, chompKeep);
        }
      }
      chompKeep = !1;
      let str = stringify.stringify(item, itemCtx, () => comment = null, () => chompKeep = !0);
      if (comment)
        str += stringifyComment.lineComment(str, itemIndent, commentString(comment));
      if (chompKeep && comment)
        chompKeep = !1;
      lines.push(blockItemPrefix + str);
    }
    let str;
    if (lines.length === 0)
      str = flowChars.start + flowChars.end;
    else {
      str = lines[0];
      for (let i = 1;i < lines.length; ++i) {
        let line = lines[i];
        str += line ? `
${indent}${line}` : `
`;
      }
    }
    if (comment) {
      if (str += `
` + stringifyComment.indentComment(commentString(comment), indent), onComment)
        onComment();
    } else if (chompKeep && onChompKeep)
      onChompKeep();
    return str;
  }
  function stringifyFlowCollection({ items }, ctx, { flowChars, itemIndent }) {
    let { indent, indentStep, flowCollectionPadding: fcPadding, options: { commentString } } = ctx;
    itemIndent += indentStep;
    let itemCtx = Object.assign({}, ctx, {
      indent: itemIndent,
      inFlow: !0,
      type: null
    }), reqNewline = !1, linesAtValue = 0, lines = [];
    for (let i = 0;i < items.length; ++i) {
      let item = items[i], comment = null;
      if (identity.isNode(item)) {
        if (item.spaceBefore)
          lines.push("");
        if (addCommentBefore(ctx, lines, item.commentBefore, !1), item.comment)
          comment = item.comment;
      } else if (identity.isPair(item)) {
        let ik = identity.isNode(item.key) ? item.key : null;
        if (ik) {
          if (ik.spaceBefore)
            lines.push("");
          if (addCommentBefore(ctx, lines, ik.commentBefore, !1), ik.comment)
            reqNewline = !0;
        }
        let iv = identity.isNode(item.value) ? item.value : null;
        if (iv) {
          if (iv.comment)
            comment = iv.comment;
          if (iv.commentBefore)
            reqNewline = !0;
        } else if (item.value == null && ik?.comment)
          comment = ik.comment;
      }
      if (comment)
        reqNewline = !0;
      let str = stringify.stringify(item, itemCtx, () => comment = null);
      if (reqNewline || (reqNewline = lines.length > linesAtValue || str.includes(`
`)), i < items.length - 1)
        str += ",";
      else if (ctx.options.trailingComma) {
        if (ctx.options.lineWidth > 0)
          reqNewline || (reqNewline = lines.reduce((sum, line) => sum + line.length + 2, 2) + (str.length + 2) > ctx.options.lineWidth);
        if (reqNewline)
          str += ",";
      }
      if (comment)
        str += stringifyComment.lineComment(str, itemIndent, commentString(comment));
      lines.push(str), linesAtValue = lines.length;
    }
    let { start, end } = flowChars;
    if (lines.length === 0)
      return start + end;
    else {
      if (!reqNewline) {
        let len = lines.reduce((sum, line) => sum + line.length + 2, 2);
        reqNewline = ctx.options.lineWidth > 0 && len > ctx.options.lineWidth;
      }
      if (reqNewline) {
        let str = start;
        for (let line of lines)
          str += line ? `
${indentStep}${indent}${line}` : `
`;
        return `${str}
${indent}${end}`;
      } else
        return `${start}${fcPadding}${lines.join(" ")}${fcPadding}${end}`;
    }
  }
  function addCommentBefore({ indent, options: { commentString } }, lines, comment, chompKeep) {
    if (comment && chompKeep)
      comment = comment.replace(/^\n+/, "");
    if (comment) {
      let ic = stringifyComment.indentComment(commentString(comment), indent);
      lines.push(ic.trimStart());
    }
  }
  exports.stringifyCollection = stringifyCollection;
});

// node_modules/yaml/dist/nodes/YAMLMap.js
var require_YAMLMap = __commonJS(function(exports) {
  var stringifyCollection = require_stringifyCollection(), addPairToJSMap = require_addPairToJSMap(), Collection = require_Collection(), identity = require_identity(), Pair = require_Pair(), Scalar = require_Scalar();
  function findPair(items, key) {
    let k = identity.isScalar(key) ? key.value : key;
    for (let it of items)
      if (identity.isPair(it)) {
        if (it.key === key || it.key === k)
          return it;
        if (identity.isScalar(it.key) && it.key.value === k)
          return it;
      }
    return;
  }

  class YAMLMap extends Collection.Collection {
    static get tagName() {
      return "tag:yaml.org,2002:map";
    }
    constructor(schema) {
      super(identity.MAP, schema);
      this.items = [];
    }
    static from(schema, obj, ctx) {
      let { keepUndefined, replacer } = ctx, map = new this(schema), add = (key, value) => {
        if (typeof replacer === "function")
          value = replacer.call(obj, key, value);
        else if (Array.isArray(replacer) && !replacer.includes(key))
          return;
        if (value !== void 0 || keepUndefined)
          map.items.push(Pair.createPair(key, value, ctx));
      };
      if (obj instanceof Map)
        for (let [key, value] of obj)
          add(key, value);
      else if (obj && typeof obj === "object")
        for (let key of Object.keys(obj))
          add(key, obj[key]);
      if (typeof schema.sortMapEntries === "function")
        map.items.sort(schema.sortMapEntries);
      return map;
    }
    add(pair, overwrite) {
      let _pair;
      if (identity.isPair(pair))
        _pair = pair;
      else if (!pair || typeof pair !== "object" || !("key" in pair))
        _pair = new Pair.Pair(pair, pair?.value);
      else
        _pair = new Pair.Pair(pair.key, pair.value);
      let prev = findPair(this.items, _pair.key), sortEntries = this.schema?.sortMapEntries;
      if (prev) {
        if (!overwrite)
          throw Error(`Key ${_pair.key} already set`);
        if (identity.isScalar(prev.value) && Scalar.isScalarValue(_pair.value))
          prev.value.value = _pair.value;
        else
          prev.value = _pair.value;
      } else if (sortEntries) {
        let i = this.items.findIndex((item) => sortEntries(_pair, item) < 0);
        if (i === -1)
          this.items.push(_pair);
        else
          this.items.splice(i, 0, _pair);
      } else
        this.items.push(_pair);
    }
    delete(key) {
      let it = findPair(this.items, key);
      if (!it)
        return !1;
      return this.items.splice(this.items.indexOf(it), 1).length > 0;
    }
    get(key, keepScalar) {
      let node = findPair(this.items, key)?.value;
      return (!keepScalar && identity.isScalar(node) ? node.value : node) ?? void 0;
    }
    has(key) {
      return !!findPair(this.items, key);
    }
    set(key, value) {
      this.add(new Pair.Pair(key, value), !0);
    }
    toJSON(_, ctx, Type) {
      let map = Type ? new Type : ctx?.mapAsMap ? /* @__PURE__ */ new Map : {};
      if (ctx?.onCreate)
        ctx.onCreate(map);
      for (let item of this.items)
        addPairToJSMap.addPairToJSMap(ctx, map, item);
      return map;
    }
    toString(ctx, onComment, onChompKeep) {
      if (!ctx)
        return JSON.stringify(this);
      for (let item of this.items)
        if (!identity.isPair(item))
          throw Error(`Map items must all be pairs; found ${JSON.stringify(item)} instead`);
      if (!ctx.allNullValues && this.hasAllNullValues(!1))
        ctx = Object.assign({}, ctx, { allNullValues: !0 });
      return stringifyCollection.stringifyCollection(this, ctx, {
        blockItemPrefix: "",
        flowChars: { start: "{", end: "}" },
        itemIndent: ctx.indent || "",
        onChompKeep,
        onComment
      });
    }
  }
  exports.YAMLMap = YAMLMap;
  exports.findPair = findPair;
});

// node_modules/yaml/dist/schema/common/map.js
var require_map = __commonJS(function(exports) {
  var identity = require_identity(), YAMLMap = require_YAMLMap(), map = {
    collection: "map",
    default: !0,
    nodeClass: YAMLMap.YAMLMap,
    tag: "tag:yaml.org,2002:map",
    resolve(map, onError) {
      if (!identity.isMap(map))
        onError("Expected a mapping for this tag");
      return map;
    },
    createNode: (schema, obj, ctx) => YAMLMap.YAMLMap.from(schema, obj, ctx)
  };
  exports.map = map;
});

// node_modules/yaml/dist/nodes/YAMLSeq.js
var require_YAMLSeq = __commonJS(function(exports) {
  var createNode = require_createNode(), stringifyCollection = require_stringifyCollection(), Collection = require_Collection(), identity = require_identity(), Scalar = require_Scalar(), toJS = require_toJS();

  class YAMLSeq extends Collection.Collection {
    static get tagName() {
      return "tag:yaml.org,2002:seq";
    }
    constructor(schema) {
      super(identity.SEQ, schema);
      this.items = [];
    }
    add(value) {
      this.items.push(value);
    }
    delete(key) {
      let idx = asItemIndex(key);
      if (typeof idx !== "number")
        return !1;
      return this.items.splice(idx, 1).length > 0;
    }
    get(key, keepScalar) {
      let idx = asItemIndex(key);
      if (typeof idx !== "number")
        return;
      let it = this.items[idx];
      return !keepScalar && identity.isScalar(it) ? it.value : it;
    }
    has(key) {
      let idx = asItemIndex(key);
      return typeof idx === "number" && idx < this.items.length;
    }
    set(key, value) {
      let idx = asItemIndex(key);
      if (typeof idx !== "number")
        throw Error(`Expected a valid index, not ${key}.`);
      let prev = this.items[idx];
      if (identity.isScalar(prev) && Scalar.isScalarValue(value))
        prev.value = value;
      else
        this.items[idx] = value;
    }
    toJSON(_, ctx) {
      let seq = [];
      if (ctx?.onCreate)
        ctx.onCreate(seq);
      let i = 0;
      for (let item of this.items)
        seq.push(toJS.toJS(item, String(i++), ctx));
      return seq;
    }
    toString(ctx, onComment, onChompKeep) {
      if (!ctx)
        return JSON.stringify(this);
      return stringifyCollection.stringifyCollection(this, ctx, {
        blockItemPrefix: "- ",
        flowChars: { start: "[", end: "]" },
        itemIndent: (ctx.indent || "") + "  ",
        onChompKeep,
        onComment
      });
    }
    static from(schema, obj, ctx) {
      let { replacer } = ctx, seq = new this(schema);
      if (obj && Symbol.iterator in Object(obj)) {
        let i = 0;
        for (let it of obj) {
          if (typeof replacer === "function") {
            let key = obj instanceof Set ? it : String(i++);
            it = replacer.call(obj, key, it);
          }
          seq.items.push(createNode.createNode(it, void 0, ctx));
        }
      }
      return seq;
    }
  }
  function asItemIndex(key) {
    let idx = identity.isScalar(key) ? key.value : key;
    if (idx && typeof idx === "string")
      idx = Number(idx);
    return typeof idx === "number" && Number.isInteger(idx) && idx >= 0 ? idx : null;
  }
  exports.YAMLSeq = YAMLSeq;
});

// node_modules/yaml/dist/schema/common/seq.js
var require_seq = __commonJS(function(exports) {
  var identity = require_identity(), YAMLSeq = require_YAMLSeq(), seq = {
    collection: "seq",
    default: !0,
    nodeClass: YAMLSeq.YAMLSeq,
    tag: "tag:yaml.org,2002:seq",
    resolve(seq, onError) {
      if (!identity.isSeq(seq))
        onError("Expected a sequence for this tag");
      return seq;
    },
    createNode: (schema, obj, ctx) => YAMLSeq.YAMLSeq.from(schema, obj, ctx)
  };
  exports.seq = seq;
});

// node_modules/yaml/dist/schema/common/string.js
var require_string = __commonJS(function(exports) {
  var stringifyString = require_stringifyString(), string = {
    identify: (value) => typeof value === "string",
    default: !0,
    tag: "tag:yaml.org,2002:str",
    resolve: (str) => str,
    stringify(item, ctx, onComment, onChompKeep) {
      return ctx = Object.assign({ actualString: !0 }, ctx), stringifyString.stringifyString(item, ctx, onComment, onChompKeep);
    }
  };
  exports.string = string;
});

// node_modules/yaml/dist/schema/common/null.js
var require_null = __commonJS(function(exports) {
  var Scalar = require_Scalar(), nullTag = {
    identify: (value) => value == null,
    createNode: () => new Scalar.Scalar(null),
    default: !0,
    tag: "tag:yaml.org,2002:null",
    test: /^(?:~|[Nn]ull|NULL)?$/,
    resolve: () => new Scalar.Scalar(null),
    stringify: ({ source }, ctx) => typeof source === "string" && nullTag.test.test(source) ? source : ctx.options.nullStr
  };
  exports.nullTag = nullTag;
});

// node_modules/yaml/dist/schema/core/bool.js
var require_bool = __commonJS(function(exports) {
  var Scalar = require_Scalar(), boolTag = {
    identify: (value) => typeof value === "boolean",
    default: !0,
    tag: "tag:yaml.org,2002:bool",
    test: /^(?:[Tt]rue|TRUE|[Ff]alse|FALSE)$/,
    resolve: (str) => new Scalar.Scalar(str[0] === "t" || str[0] === "T"),
    stringify({ source, value }, ctx) {
      if (source && boolTag.test.test(source)) {
        let sv = source[0] === "t" || source[0] === "T";
        if (value === sv)
          return source;
      }
      return value ? ctx.options.trueStr : ctx.options.falseStr;
    }
  };
  exports.boolTag = boolTag;
});

// node_modules/yaml/dist/stringify/stringifyNumber.js
var require_stringifyNumber = __commonJS(function(exports) {
  function stringifyNumber({ format, minFractionDigits, tag, value }) {
    if (typeof value === "bigint")
      return String(value);
    let num = typeof value === "number" ? value : Number(value);
    if (!isFinite(num))
      return isNaN(num) ? ".nan" : num < 0 ? "-.inf" : ".inf";
    let n = Object.is(value, -0) ? "-0" : JSON.stringify(value);
    if (!format && minFractionDigits && (!tag || tag === "tag:yaml.org,2002:float") && /^-?\d/.test(n) && !n.includes("e")) {
      let i = n.indexOf(".");
      if (i < 0)
        i = n.length, n += ".";
      let d = minFractionDigits - (n.length - i - 1);
      while (d-- > 0)
        n += "0";
    }
    return n;
  }
  exports.stringifyNumber = stringifyNumber;
});

// node_modules/yaml/dist/schema/core/float.js
var require_float = __commonJS(function(exports) {
  var Scalar = require_Scalar(), stringifyNumber = require_stringifyNumber(), floatNaN = {
    identify: (value) => typeof value === "number",
    default: !0,
    tag: "tag:yaml.org,2002:float",
    test: /^(?:[-+]?\.(?:inf|Inf|INF)|\.nan|\.NaN|\.NAN)$/,
    resolve: (str) => str.slice(-3).toLowerCase() === "nan" ? NaN : str[0] === "-" ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY,
    stringify: stringifyNumber.stringifyNumber
  }, floatExp = {
    identify: (value) => typeof value === "number",
    default: !0,
    tag: "tag:yaml.org,2002:float",
    format: "EXP",
    test: /^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)[eE][-+]?[0-9]+$/,
    resolve: (str) => parseFloat(str),
    stringify(node) {
      let num = Number(node.value);
      return isFinite(num) ? num.toExponential() : stringifyNumber.stringifyNumber(node);
    }
  }, float = {
    identify: (value) => typeof value === "number",
    default: !0,
    tag: "tag:yaml.org,2002:float",
    test: /^[-+]?(?:\.[0-9]+|[0-9]+\.[0-9]*)$/,
    resolve(str) {
      let node = new Scalar.Scalar(parseFloat(str)), dot = str.indexOf(".");
      if (dot !== -1 && str[str.length - 1] === "0")
        node.minFractionDigits = str.length - dot - 1;
      return node;
    },
    stringify: stringifyNumber.stringifyNumber
  };
  exports.float = float;
  exports.floatExp = floatExp;
  exports.floatNaN = floatNaN;
});

// node_modules/yaml/dist/schema/core/int.js
var require_int = __commonJS(function(exports) {
  var stringifyNumber = require_stringifyNumber(), intIdentify = (value) => typeof value === "bigint" || Number.isInteger(value), intResolve = (str, offset, radix, { intAsBigInt }) => intAsBigInt ? BigInt(str) : parseInt(str.substring(offset), radix);
  function intStringify(node, radix, prefix) {
    let { value } = node;
    if (intIdentify(value) && value >= 0)
      return prefix + value.toString(radix);
    return stringifyNumber.stringifyNumber(node);
  }
  var intOct = {
    identify: (value) => intIdentify(value) && value >= 0,
    default: !0,
    tag: "tag:yaml.org,2002:int",
    format: "OCT",
    test: /^0o[0-7]+$/,
    resolve: (str, _onError, opt) => intResolve(str, 2, 8, opt),
    stringify: (node) => intStringify(node, 8, "0o")
  }, int = {
    identify: intIdentify,
    default: !0,
    tag: "tag:yaml.org,2002:int",
    test: /^[-+]?[0-9]+$/,
    resolve: (str, _onError, opt) => intResolve(str, 0, 10, opt),
    stringify: stringifyNumber.stringifyNumber
  }, intHex = {
    identify: (value) => intIdentify(value) && value >= 0,
    default: !0,
    tag: "tag:yaml.org,2002:int",
    format: "HEX",
    test: /^0x[0-9a-fA-F]+$/,
    resolve: (str, _onError, opt) => intResolve(str, 2, 16, opt),
    stringify: (node) => intStringify(node, 16, "0x")
  };
  exports.int = int;
  exports.intHex = intHex;
  exports.intOct = intOct;
});

// node_modules/yaml/dist/schema/core/schema.js
var require_schema = __commonJS(function(exports) {
  var map = require_map(), _null = require_null(), seq = require_seq(), string = require_string(), bool = require_bool(), float = require_float(), int = require_int(), schema = [
    map.map,
    seq.seq,
    string.string,
    _null.nullTag,
    bool.boolTag,
    int.intOct,
    int.int,
    int.intHex,
    float.floatNaN,
    float.floatExp,
    float.float
  ];
  exports.schema = schema;
});

// node_modules/yaml/dist/schema/json/schema.js
var require_schema2 = __commonJS(function(exports) {
  var Scalar = require_Scalar(), map = require_map(), seq = require_seq();
  function intIdentify(value) {
    return typeof value === "bigint" || Number.isInteger(value);
  }
  var stringifyJSON = ({ value }) => JSON.stringify(value), jsonScalars = [
    {
      identify: (value) => typeof value === "string",
      default: !0,
      tag: "tag:yaml.org,2002:str",
      resolve: (str) => str,
      stringify: stringifyJSON
    },
    {
      identify: (value) => value == null,
      createNode: () => new Scalar.Scalar(null),
      default: !0,
      tag: "tag:yaml.org,2002:null",
      test: /^null$/,
      resolve: () => null,
      stringify: stringifyJSON
    },
    {
      identify: (value) => typeof value === "boolean",
      default: !0,
      tag: "tag:yaml.org,2002:bool",
      test: /^true$|^false$/,
      resolve: (str) => str === "true",
      stringify: stringifyJSON
    },
    {
      identify: intIdentify,
      default: !0,
      tag: "tag:yaml.org,2002:int",
      test: /^-?(?:0|[1-9][0-9]*)$/,
      resolve: (str, _onError, { intAsBigInt }) => intAsBigInt ? BigInt(str) : parseInt(str, 10),
      stringify: ({ value }) => intIdentify(value) ? value.toString() : JSON.stringify(value)
    },
    {
      identify: (value) => typeof value === "number",
      default: !0,
      tag: "tag:yaml.org,2002:float",
      test: /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]*)?(?:[eE][-+]?[0-9]+)?$/,
      resolve: (str) => parseFloat(str),
      stringify: stringifyJSON
    }
  ], jsonError = {
    default: !0,
    tag: "",
    test: /^/,
    resolve(str, onError) {
      return onError(`Unresolved plain scalar ${JSON.stringify(str)}`), str;
    }
  }, schema = [map.map, seq.seq].concat(jsonScalars, jsonError);
  exports.schema = schema;
});

// node_modules/yaml/dist/schema/yaml-1.1/binary.js
var require_binary = __commonJS(function(exports) {
  var node_buffer = __require("buffer"), Scalar = require_Scalar(), stringifyString = require_stringifyString(), binary = {
    identify: (value) => value instanceof Uint8Array,
    default: !1,
    tag: "tag:yaml.org,2002:binary",
    resolve(src, onError) {
      if (typeof node_buffer.Buffer === "function")
        return node_buffer.Buffer.from(src, "base64");
      else if (typeof atob === "function") {
        let str = atob(src.replace(/[\n\r]/g, "")), buffer = new Uint8Array(str.length);
        for (let i = 0;i < str.length; ++i)
          buffer[i] = str.charCodeAt(i);
        return buffer;
      } else
        return onError("This environment does not support reading binary tags; either Buffer or atob is required"), src;
    },
    stringify({ comment, type, value }, ctx, onComment, onChompKeep) {
      if (!value)
        return "";
      let buf = value, str;
      if (typeof node_buffer.Buffer === "function")
        str = buf instanceof node_buffer.Buffer ? buf.toString("base64") : node_buffer.Buffer.from(buf.buffer).toString("base64");
      else if (typeof btoa === "function") {
        let s = "";
        for (let i = 0;i < buf.length; ++i)
          s += String.fromCharCode(buf[i]);
        str = btoa(s);
      } else
        throw Error("This environment does not support writing binary tags; either Buffer or btoa is required");
      if (type ?? (type = Scalar.Scalar.BLOCK_LITERAL), type !== Scalar.Scalar.QUOTE_DOUBLE) {
        let lineWidth = Math.max(ctx.options.lineWidth - ctx.indent.length, ctx.options.minContentWidth), n = Math.ceil(str.length / lineWidth), lines = Array(n);
        for (let i = 0, o = 0;i < n; ++i, o += lineWidth)
          lines[i] = str.substr(o, lineWidth);
        str = lines.join(type === Scalar.Scalar.BLOCK_LITERAL ? `
` : " ");
      }
      return stringifyString.stringifyString({ comment, type, value: str }, ctx, onComment, onChompKeep);
    }
  };
  exports.binary = binary;
});

// node_modules/yaml/dist/schema/yaml-1.1/pairs.js
var require_pairs = __commonJS(function(exports) {
  var identity = require_identity(), Pair = require_Pair(), Scalar = require_Scalar(), YAMLSeq = require_YAMLSeq();
  function resolvePairs(seq, onError) {
    if (identity.isSeq(seq))
      for (let i = 0;i < seq.items.length; ++i) {
        let item = seq.items[i];
        if (identity.isPair(item))
          continue;
        else if (identity.isMap(item)) {
          if (item.items.length > 1)
            onError("Each pair must have its own sequence indicator");
          let pair = item.items[0] || new Pair.Pair(new Scalar.Scalar(null));
          if (item.commentBefore)
            pair.key.commentBefore = pair.key.commentBefore ? `${item.commentBefore}
${pair.key.commentBefore}` : item.commentBefore;
          if (item.comment) {
            let cn = pair.value ?? pair.key;
            cn.comment = cn.comment ? `${item.comment}
${cn.comment}` : item.comment;
          }
          item = pair;
        }
        seq.items[i] = identity.isPair(item) ? item : new Pair.Pair(item);
      }
    else
      onError("Expected a sequence for this tag");
    return seq;
  }
  function createPairs(schema, iterable, ctx) {
    let { replacer } = ctx, pairs = new YAMLSeq.YAMLSeq(schema);
    pairs.tag = "tag:yaml.org,2002:pairs";
    let i = 0;
    if (iterable && Symbol.iterator in Object(iterable))
      for (let it of iterable) {
        if (typeof replacer === "function")
          it = replacer.call(iterable, String(i++), it);
        let key, value;
        if (Array.isArray(it))
          if (it.length === 2)
            key = it[0], value = it[1];
          else
            throw TypeError(`Expected [key, value] tuple: ${it}`);
        else if (it && it instanceof Object) {
          let keys = Object.keys(it);
          if (keys.length === 1)
            key = keys[0], value = it[key];
          else
            throw TypeError(`Expected tuple with one key, not ${keys.length} keys`);
        } else
          key = it;
        pairs.items.push(Pair.createPair(key, value, ctx));
      }
    return pairs;
  }
  var pairs = {
    collection: "seq",
    default: !1,
    tag: "tag:yaml.org,2002:pairs",
    resolve: resolvePairs,
    createNode: createPairs
  };
  exports.createPairs = createPairs;
  exports.pairs = pairs;
  exports.resolvePairs = resolvePairs;
});

// node_modules/yaml/dist/schema/yaml-1.1/omap.js
var require_omap = __commonJS(function(exports) {
  var identity = require_identity(), toJS = require_toJS(), YAMLMap = require_YAMLMap(), YAMLSeq = require_YAMLSeq(), pairs = require_pairs();

  class YAMLOMap extends YAMLSeq.YAMLSeq {
    constructor() {
      super();
      this.add = YAMLMap.YAMLMap.prototype.add.bind(this), this.delete = YAMLMap.YAMLMap.prototype.delete.bind(this), this.get = YAMLMap.YAMLMap.prototype.get.bind(this), this.has = YAMLMap.YAMLMap.prototype.has.bind(this), this.set = YAMLMap.YAMLMap.prototype.set.bind(this), this.tag = YAMLOMap.tag;
    }
    toJSON(_, ctx) {
      if (!ctx)
        return super.toJSON(_);
      let map = /* @__PURE__ */ new Map;
      if (ctx?.onCreate)
        ctx.onCreate(map);
      for (let pair of this.items) {
        let key, value;
        if (identity.isPair(pair))
          key = toJS.toJS(pair.key, "", ctx), value = toJS.toJS(pair.value, key, ctx);
        else
          key = toJS.toJS(pair, "", ctx);
        if (map.has(key))
          throw Error("Ordered maps must not include duplicate keys");
        map.set(key, value);
      }
      return map;
    }
    static from(schema, iterable, ctx) {
      let pairs$1 = pairs.createPairs(schema, iterable, ctx), omap = new this;
      return omap.items = pairs$1.items, omap;
    }
  }
  YAMLOMap.tag = "tag:yaml.org,2002:omap";
  var omap = {
    collection: "seq",
    identify: (value) => value instanceof Map,
    nodeClass: YAMLOMap,
    default: !1,
    tag: "tag:yaml.org,2002:omap",
    resolve(seq, onError) {
      let pairs$1 = pairs.resolvePairs(seq, onError), seenKeys = [];
      for (let { key } of pairs$1.items)
        if (identity.isScalar(key))
          if (seenKeys.includes(key.value))
            onError(`Ordered maps must not include duplicate keys: ${key.value}`);
          else
            seenKeys.push(key.value);
      return Object.assign(new YAMLOMap, pairs$1);
    },
    createNode: (schema, iterable, ctx) => YAMLOMap.from(schema, iterable, ctx)
  };
  exports.YAMLOMap = YAMLOMap;
  exports.omap = omap;
});

// node_modules/yaml/dist/schema/yaml-1.1/bool.js
var require_bool2 = __commonJS(function(exports) {
  var Scalar = require_Scalar();
  function boolStringify({ value, source }, ctx) {
    if (source && (value ? trueTag : falseTag).test.test(source))
      return source;
    return value ? ctx.options.trueStr : ctx.options.falseStr;
  }
  var trueTag = {
    identify: (value) => value === !0,
    default: !0,
    tag: "tag:yaml.org,2002:bool",
    test: /^(?:Y|y|[Yy]es|YES|[Tt]rue|TRUE|[Oo]n|ON)$/,
    resolve: () => new Scalar.Scalar(!0),
    stringify: boolStringify
  }, falseTag = {
    identify: (value) => value === !1,
    default: !0,
    tag: "tag:yaml.org,2002:bool",
    test: /^(?:N|n|[Nn]o|NO|[Ff]alse|FALSE|[Oo]ff|OFF)$/,
    resolve: () => new Scalar.Scalar(!1),
    stringify: boolStringify
  };
  exports.falseTag = falseTag;
  exports.trueTag = trueTag;
});

// node_modules/yaml/dist/schema/yaml-1.1/float.js
var require_float2 = __commonJS(function(exports) {
  var Scalar = require_Scalar(), stringifyNumber = require_stringifyNumber(), floatNaN = {
    identify: (value) => typeof value === "number",
    default: !0,
    tag: "tag:yaml.org,2002:float",
    test: /^(?:[-+]?\.(?:inf|Inf|INF)|\.nan|\.NaN|\.NAN)$/,
    resolve: (str) => str.slice(-3).toLowerCase() === "nan" ? NaN : str[0] === "-" ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY,
    stringify: stringifyNumber.stringifyNumber
  }, floatExp = {
    identify: (value) => typeof value === "number",
    default: !0,
    tag: "tag:yaml.org,2002:float",
    format: "EXP",
    test: /^[-+]?(?:[0-9][0-9_]*)?(?:\.[0-9_]*)?[eE][-+]?[0-9]+$/,
    resolve: (str) => parseFloat(str.replace(/_/g, "")),
    stringify(node) {
      let num = Number(node.value);
      return isFinite(num) ? num.toExponential() : stringifyNumber.stringifyNumber(node);
    }
  }, float = {
    identify: (value) => typeof value === "number",
    default: !0,
    tag: "tag:yaml.org,2002:float",
    test: /^[-+]?(?:[0-9][0-9_]*)?\.[0-9_]*$/,
    resolve(str) {
      let node = new Scalar.Scalar(parseFloat(str.replace(/_/g, ""))), dot = str.indexOf(".");
      if (dot !== -1) {
        let f = str.substring(dot + 1).replace(/_/g, "");
        if (f[f.length - 1] === "0")
          node.minFractionDigits = f.length;
      }
      return node;
    },
    stringify: stringifyNumber.stringifyNumber
  };
  exports.float = float;
  exports.floatExp = floatExp;
  exports.floatNaN = floatNaN;
});

// node_modules/yaml/dist/schema/yaml-1.1/int.js
var require_int2 = __commonJS(function(exports) {
  var stringifyNumber = require_stringifyNumber(), intIdentify = (value) => typeof value === "bigint" || Number.isInteger(value);
  function intResolve(str, offset, radix, { intAsBigInt }) {
    let sign = str[0];
    if (sign === "-" || sign === "+")
      offset += 1;
    if (str = str.substring(offset).replace(/_/g, ""), intAsBigInt) {
      switch (radix) {
        case 2:
          str = `0b${str}`;
          break;
        case 8:
          str = `0o${str}`;
          break;
        case 16:
          str = `0x${str}`;
          break;
      }
      let n = BigInt(str);
      return sign === "-" ? BigInt(-1) * n : n;
    }
    let n = parseInt(str, radix);
    return sign === "-" ? -1 * n : n;
  }
  function intStringify(node, radix, prefix) {
    let { value } = node;
    if (intIdentify(value)) {
      let str = value.toString(radix);
      return value < 0 ? "-" + prefix + str.substr(1) : prefix + str;
    }
    return stringifyNumber.stringifyNumber(node);
  }
  var intBin = {
    identify: intIdentify,
    default: !0,
    tag: "tag:yaml.org,2002:int",
    format: "BIN",
    test: /^[-+]?0b[0-1_]+$/,
    resolve: (str, _onError, opt) => intResolve(str, 2, 2, opt),
    stringify: (node) => intStringify(node, 2, "0b")
  }, intOct = {
    identify: intIdentify,
    default: !0,
    tag: "tag:yaml.org,2002:int",
    format: "OCT",
    test: /^[-+]?0[0-7_]+$/,
    resolve: (str, _onError, opt) => intResolve(str, 1, 8, opt),
    stringify: (node) => intStringify(node, 8, "0")
  }, int = {
    identify: intIdentify,
    default: !0,
    tag: "tag:yaml.org,2002:int",
    test: /^[-+]?[0-9][0-9_]*$/,
    resolve: (str, _onError, opt) => intResolve(str, 0, 10, opt),
    stringify: stringifyNumber.stringifyNumber
  }, intHex = {
    identify: intIdentify,
    default: !0,
    tag: "tag:yaml.org,2002:int",
    format: "HEX",
    test: /^[-+]?0x[0-9a-fA-F_]+$/,
    resolve: (str, _onError, opt) => intResolve(str, 2, 16, opt),
    stringify: (node) => intStringify(node, 16, "0x")
  };
  exports.int = int;
  exports.intBin = intBin;
  exports.intHex = intHex;
  exports.intOct = intOct;
});

// node_modules/yaml/dist/schema/yaml-1.1/set.js
var require_set = __commonJS(function(exports) {
  var identity = require_identity(), Pair = require_Pair(), YAMLMap = require_YAMLMap();

  class YAMLSet extends YAMLMap.YAMLMap {
    constructor(schema) {
      super(schema);
      this.tag = YAMLSet.tag;
    }
    add(key) {
      let pair;
      if (identity.isPair(key))
        pair = key;
      else if (key && typeof key === "object" && "key" in key && "value" in key && key.value === null)
        pair = new Pair.Pair(key.key, null);
      else
        pair = new Pair.Pair(key, null);
      if (!YAMLMap.findPair(this.items, pair.key))
        this.items.push(pair);
    }
    get(key, keepPair) {
      let pair = YAMLMap.findPair(this.items, key);
      return !keepPair && identity.isPair(pair) ? identity.isScalar(pair.key) ? pair.key.value : pair.key : pair;
    }
    set(key, value) {
      if (typeof value !== "boolean")
        throw Error(`Expected boolean value for set(key, value) in a YAML set, not ${typeof value}`);
      let prev = YAMLMap.findPair(this.items, key);
      if (prev && !value)
        this.items.splice(this.items.indexOf(prev), 1);
      else if (!prev && value)
        this.items.push(new Pair.Pair(key));
    }
    toJSON(_, ctx) {
      return super.toJSON(_, ctx, Set);
    }
    toString(ctx, onComment, onChompKeep) {
      if (!ctx)
        return JSON.stringify(this);
      if (this.hasAllNullValues(!0))
        return super.toString(Object.assign({}, ctx, { allNullValues: !0 }), onComment, onChompKeep);
      else
        throw Error("Set items must all have null values");
    }
    static from(schema, iterable, ctx) {
      let { replacer } = ctx, set = new this(schema);
      if (iterable && Symbol.iterator in Object(iterable))
        for (let value of iterable) {
          if (typeof replacer === "function")
            value = replacer.call(iterable, value, value);
          set.items.push(Pair.createPair(value, null, ctx));
        }
      return set;
    }
  }
  YAMLSet.tag = "tag:yaml.org,2002:set";
  var set = {
    collection: "map",
    identify: (value) => value instanceof Set,
    nodeClass: YAMLSet,
    default: !1,
    tag: "tag:yaml.org,2002:set",
    createNode: (schema, iterable, ctx) => YAMLSet.from(schema, iterable, ctx),
    resolve(map, onError) {
      if (identity.isMap(map))
        if (map.hasAllNullValues(!0))
          return Object.assign(new YAMLSet, map);
        else
          onError("Set items must all have null values");
      else
        onError("Expected a mapping for this tag");
      return map;
    }
  };
  exports.YAMLSet = YAMLSet;
  exports.set = set;
});

// node_modules/yaml/dist/schema/yaml-1.1/timestamp.js
var require_timestamp = __commonJS(function(exports) {
  var stringifyNumber = require_stringifyNumber();
  function parseSexagesimal(str, asBigInt) {
    let sign = str[0], parts = sign === "-" || sign === "+" ? str.substring(1) : str, num = (n) => asBigInt ? BigInt(n) : Number(n), res = parts.replace(/_/g, "").split(":").reduce((res, p) => res * num(60) + num(p), num(0));
    return sign === "-" ? num(-1) * res : res;
  }
  function stringifySexagesimal(node) {
    let { value } = node, num = (n) => n;
    if (typeof value === "bigint")
      num = (n) => BigInt(n);
    else if (isNaN(value) || !isFinite(value))
      return stringifyNumber.stringifyNumber(node);
    let sign = "";
    if (value < 0)
      sign = "-", value *= num(-1);
    let _60 = num(60), parts = [value % _60];
    if (value < 60)
      parts.unshift(0);
    else if (value = (value - parts[0]) / _60, parts.unshift(value % _60), value >= 60)
      value = (value - parts[0]) / _60, parts.unshift(value);
    return sign + parts.map((n) => String(n).padStart(2, "0")).join(":").replace(/000000\d*$/, "");
  }
  var intTime = {
    identify: (value) => typeof value === "bigint" || Number.isInteger(value),
    default: !0,
    tag: "tag:yaml.org,2002:int",
    format: "TIME",
    test: /^[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+$/,
    resolve: (str, _onError, { intAsBigInt }) => parseSexagesimal(str, intAsBigInt),
    stringify: stringifySexagesimal
  }, floatTime = {
    identify: (value) => typeof value === "number",
    default: !0,
    tag: "tag:yaml.org,2002:float",
    format: "TIME",
    test: /^[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*$/,
    resolve: (str) => parseSexagesimal(str, !1),
    stringify: stringifySexagesimal
  }, timestamp = {
    identify: (value) => value instanceof Date,
    default: !0,
    tag: "tag:yaml.org,2002:timestamp",
    test: RegExp("^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})(?:(?:t|T|[ \\t]+)([0-9]{1,2}):([0-9]{1,2}):([0-9]{1,2}(\\.[0-9]+)?)(?:[ \\t]*(Z|[-+][012]?[0-9](?::[0-9]{2})?))?)?$"),
    resolve(str) {
      let match = str.match(timestamp.test);
      if (!match)
        throw Error("!!timestamp expects a date, starting with yyyy-mm-dd");
      let [, year, month, day, hour, minute, second] = match.map(Number), millisec = match[7] ? Number((match[7] + "00").substr(1, 3)) : 0, date = Date.UTC(year, month - 1, day, hour || 0, minute || 0, second || 0, millisec), tz = match[8];
      if (tz && tz !== "Z") {
        let d = parseSexagesimal(tz, !1);
        if (Math.abs(d) < 30)
          d *= 60;
        date -= 60000 * d;
      }
      return new Date(date);
    },
    stringify: ({ value }) => value?.toISOString().replace(/(T00:00:00)?\.000Z$/, "") ?? ""
  };
  exports.floatTime = floatTime;
  exports.intTime = intTime;
  exports.timestamp = timestamp;
});

// node_modules/yaml/dist/schema/yaml-1.1/schema.js
var require_schema3 = __commonJS(function(exports) {
  var map = require_map(), _null = require_null(), seq = require_seq(), string = require_string(), binary = require_binary(), bool = require_bool2(), float = require_float2(), int = require_int2(), merge = require_merge(), omap = require_omap(), pairs = require_pairs(), set = require_set(), timestamp = require_timestamp(), schema = [
    map.map,
    seq.seq,
    string.string,
    _null.nullTag,
    bool.trueTag,
    bool.falseTag,
    int.intBin,
    int.intOct,
    int.int,
    int.intHex,
    float.floatNaN,
    float.floatExp,
    float.float,
    binary.binary,
    merge.merge,
    omap.omap,
    pairs.pairs,
    set.set,
    timestamp.intTime,
    timestamp.floatTime,
    timestamp.timestamp
  ];
  exports.schema = schema;
});

// node_modules/yaml/dist/schema/tags.js
var require_tags = __commonJS(function(exports) {
  var map = require_map(), _null = require_null(), seq = require_seq(), string = require_string(), bool = require_bool(), float = require_float(), int = require_int(), schema = require_schema(), schema$1 = require_schema2(), binary = require_binary(), merge = require_merge(), omap = require_omap(), pairs = require_pairs(), schema$2 = require_schema3(), set = require_set(), timestamp = require_timestamp(), schemas = /* @__PURE__ */ new Map([
    ["core", schema.schema],
    ["failsafe", [map.map, seq.seq, string.string]],
    ["json", schema$1.schema],
    ["yaml11", schema$2.schema],
    ["yaml-1.1", schema$2.schema]
  ]), tagsByName = {
    binary: binary.binary,
    bool: bool.boolTag,
    float: float.float,
    floatExp: float.floatExp,
    floatNaN: float.floatNaN,
    floatTime: timestamp.floatTime,
    int: int.int,
    intHex: int.intHex,
    intOct: int.intOct,
    intTime: timestamp.intTime,
    map: map.map,
    merge: merge.merge,
    null: _null.nullTag,
    omap: omap.omap,
    pairs: pairs.pairs,
    seq: seq.seq,
    set: set.set,
    timestamp: timestamp.timestamp
  }, coreKnownTags = {
    "tag:yaml.org,2002:binary": binary.binary,
    "tag:yaml.org,2002:merge": merge.merge,
    "tag:yaml.org,2002:omap": omap.omap,
    "tag:yaml.org,2002:pairs": pairs.pairs,
    "tag:yaml.org,2002:set": set.set,
    "tag:yaml.org,2002:timestamp": timestamp.timestamp
  };
  function getTags(customTags, schemaName, addMergeTag) {
    let schemaTags = schemas.get(schemaName);
    if (schemaTags && !customTags)
      return addMergeTag && !schemaTags.includes(merge.merge) ? schemaTags.concat(merge.merge) : schemaTags.slice();
    let tags = schemaTags;
    if (!tags)
      if (Array.isArray(customTags))
        tags = [];
      else {
        let keys = Array.from(schemas.keys()).filter((key) => key !== "yaml11").map((key) => JSON.stringify(key)).join(", ");
        throw Error(`Unknown schema "${schemaName}"; use one of ${keys} or define customTags array`);
      }
    if (Array.isArray(customTags))
      for (let tag of customTags)
        tags = tags.concat(tag);
    else if (typeof customTags === "function")
      tags = customTags(tags.slice());
    if (addMergeTag)
      tags = tags.concat(merge.merge);
    return tags.reduce((tags, tag) => {
      let tagObj = typeof tag === "string" ? tagsByName[tag] : tag;
      if (!tagObj) {
        let tagName = JSON.stringify(tag), keys = Object.keys(tagsByName).map((key) => JSON.stringify(key)).join(", ");
        throw Error(`Unknown custom tag ${tagName}; use one of ${keys}`);
      }
      if (!tags.includes(tagObj))
        tags.push(tagObj);
      return tags;
    }, []);
  }
  exports.coreKnownTags = coreKnownTags;
  exports.getTags = getTags;
});

// node_modules/yaml/dist/schema/Schema.js
var require_Schema = __commonJS(function(exports) {
  var identity = require_identity(), map = require_map(), seq = require_seq(), string = require_string(), tags = require_tags(), sortMapEntriesByKey = (a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0;

  class Schema {
    constructor({ compat, customTags, merge, resolveKnownTags, schema, sortMapEntries, toStringDefaults }) {
      this.compat = Array.isArray(compat) ? tags.getTags(compat, "compat") : compat ? tags.getTags(null, compat) : null, this.name = typeof schema === "string" && schema || "core", this.knownTags = resolveKnownTags ? tags.coreKnownTags : {}, this.tags = tags.getTags(customTags, this.name, merge), this.toStringOptions = toStringDefaults ?? null, Object.defineProperty(this, identity.MAP, { value: map.map }), Object.defineProperty(this, identity.SCALAR, { value: string.string }), Object.defineProperty(this, identity.SEQ, { value: seq.seq }), this.sortMapEntries = typeof sortMapEntries === "function" ? sortMapEntries : sortMapEntries === !0 ? sortMapEntriesByKey : null;
    }
    clone() {
      let copy = Object.create(Schema.prototype, Object.getOwnPropertyDescriptors(this));
      return copy.tags = this.tags.slice(), copy;
    }
  }
  exports.Schema = Schema;
});

// node_modules/yaml/dist/stringify/stringifyDocument.js
var require_stringifyDocument = __commonJS(function(exports) {
  var identity = require_identity(), stringify = require_stringify(), stringifyComment = require_stringifyComment();
  function stringifyDocument(doc, options) {
    let lines = [], hasDirectives = options.directives === !0;
    if (options.directives !== !1 && doc.directives) {
      let dir = doc.directives.toString(doc);
      if (dir)
        lines.push(dir), hasDirectives = !0;
      else if (doc.directives.docStart)
        hasDirectives = !0;
    }
    if (hasDirectives)
      lines.push("---");
    let ctx = stringify.createStringifyContext(doc, options), { commentString } = ctx.options;
    if (doc.commentBefore) {
      if (lines.length !== 1)
        lines.unshift("");
      let cs = commentString(doc.commentBefore);
      lines.unshift(stringifyComment.indentComment(cs, ""));
    }
    let chompKeep = !1, contentComment = null;
    if (doc.contents) {
      if (identity.isNode(doc.contents)) {
        if (doc.contents.spaceBefore && hasDirectives)
          lines.push("");
        if (doc.contents.commentBefore) {
          let cs = commentString(doc.contents.commentBefore);
          lines.push(stringifyComment.indentComment(cs, ""));
        }
        ctx.forceBlockIndent = !!doc.comment, contentComment = doc.contents.comment;
      }
      let onChompKeep = contentComment ? void 0 : () => chompKeep = !0, body = stringify.stringify(doc.contents, ctx, () => contentComment = null, onChompKeep);
      if (contentComment)
        body += stringifyComment.lineComment(body, "", commentString(contentComment));
      if ((body[0] === "|" || body[0] === ">") && lines[lines.length - 1] === "---")
        lines[lines.length - 1] = `--- ${body}`;
      else
        lines.push(body);
    } else
      lines.push(stringify.stringify(doc.contents, ctx));
    if (doc.directives?.docEnd)
      if (doc.comment) {
        let cs = commentString(doc.comment);
        if (cs.includes(`
`))
          lines.push("..."), lines.push(stringifyComment.indentComment(cs, ""));
        else
          lines.push(`... ${cs}`);
      } else
        lines.push("...");
    else {
      let dc = doc.comment;
      if (dc && chompKeep)
        dc = dc.replace(/^\n+/, "");
      if (dc) {
        if ((!chompKeep || contentComment) && lines[lines.length - 1] !== "")
          lines.push("");
        lines.push(stringifyComment.indentComment(commentString(dc), ""));
      }
    }
    return lines.join(`
`) + `
`;
  }
  exports.stringifyDocument = stringifyDocument;
});

// node_modules/yaml/dist/doc/Document.js
var require_Document = __commonJS(function(exports) {
  var Alias = require_Alias(), Collection = require_Collection(), identity = require_identity(), Pair = require_Pair(), toJS = require_toJS(), Schema = require_Schema(), stringifyDocument = require_stringifyDocument(), anchors = require_anchors(), applyReviver = require_applyReviver(), createNode = require_createNode(), directives = require_directives();

  class Document {
    constructor(value, replacer, options) {
      this.commentBefore = null, this.comment = null, this.errors = [], this.warnings = [], Object.defineProperty(this, identity.NODE_TYPE, { value: identity.DOC });
      let _replacer = null;
      if (typeof replacer === "function" || Array.isArray(replacer))
        _replacer = replacer;
      else if (options === void 0 && replacer)
        options = replacer, replacer = void 0;
      let opt = Object.assign({
        intAsBigInt: !1,
        keepSourceTokens: !1,
        logLevel: "warn",
        prettyErrors: !0,
        strict: !0,
        stringKeys: !1,
        uniqueKeys: !0,
        version: "1.2"
      }, options);
      this.options = opt;
      let { version } = opt;
      if (options?._directives) {
        if (this.directives = options._directives.atDocument(), this.directives.yaml.explicit)
          version = this.directives.yaml.version;
      } else
        this.directives = new directives.Directives({ version });
      this.setSchema(version, options), this.contents = value === void 0 ? null : this.createNode(value, _replacer, options);
    }
    clone() {
      let copy = Object.create(Document.prototype, {
        [identity.NODE_TYPE]: { value: identity.DOC }
      });
      if (copy.commentBefore = this.commentBefore, copy.comment = this.comment, copy.errors = this.errors.slice(), copy.warnings = this.warnings.slice(), copy.options = Object.assign({}, this.options), this.directives)
        copy.directives = this.directives.clone();
      if (copy.schema = this.schema.clone(), copy.contents = identity.isNode(this.contents) ? this.contents.clone(copy.schema) : this.contents, this.range)
        copy.range = this.range.slice();
      return copy;
    }
    add(value) {
      if (assertCollection(this.contents))
        this.contents.add(value);
    }
    addIn(path, value) {
      if (assertCollection(this.contents))
        this.contents.addIn(path, value);
    }
    createAlias(node, name) {
      if (!node.anchor) {
        let prev = anchors.anchorNames(this);
        node.anchor = !name || prev.has(name) ? anchors.findNewAnchor(name || "a", prev) : name;
      }
      return new Alias.Alias(node.anchor);
    }
    createNode(value, replacer, options) {
      let _replacer = void 0;
      if (typeof replacer === "function")
        value = replacer.call({ "": value }, "", value), _replacer = replacer;
      else if (Array.isArray(replacer)) {
        let keyToStr = (v) => typeof v === "number" || v instanceof String || v instanceof Number, asStr = replacer.filter(keyToStr).map(String);
        if (asStr.length > 0)
          replacer = replacer.concat(asStr);
        _replacer = replacer;
      } else if (options === void 0 && replacer)
        options = replacer, replacer = void 0;
      let { aliasDuplicateObjects, anchorPrefix, flow, keepUndefined, onTagObj, tag } = options ?? {}, { onAnchor, setAnchors, sourceObjects } = anchors.createNodeAnchors(this, anchorPrefix || "a"), ctx = {
        aliasDuplicateObjects: aliasDuplicateObjects ?? !0,
        keepUndefined: keepUndefined ?? !1,
        onAnchor,
        onTagObj,
        replacer: _replacer,
        schema: this.schema,
        sourceObjects
      }, node = createNode.createNode(value, tag, ctx);
      if (flow && identity.isCollection(node))
        node.flow = !0;
      return setAnchors(), node;
    }
    createPair(key, value, options = {}) {
      let k = this.createNode(key, null, options), v = this.createNode(value, null, options);
      return new Pair.Pair(k, v);
    }
    delete(key) {
      return assertCollection(this.contents) ? this.contents.delete(key) : !1;
    }
    deleteIn(path) {
      if (Collection.isEmptyPath(path)) {
        if (this.contents == null)
          return !1;
        return this.contents = null, !0;
      }
      return assertCollection(this.contents) ? this.contents.deleteIn(path) : !1;
    }
    get(key, keepScalar) {
      return identity.isCollection(this.contents) ? this.contents.get(key, keepScalar) : void 0;
    }
    getIn(path, keepScalar) {
      if (Collection.isEmptyPath(path))
        return !keepScalar && identity.isScalar(this.contents) ? this.contents.value : this.contents;
      return identity.isCollection(this.contents) ? this.contents.getIn(path, keepScalar) : void 0;
    }
    has(key) {
      return identity.isCollection(this.contents) ? this.contents.has(key) : !1;
    }
    hasIn(path) {
      if (Collection.isEmptyPath(path))
        return this.contents !== void 0;
      return identity.isCollection(this.contents) ? this.contents.hasIn(path) : !1;
    }
    set(key, value) {
      if (this.contents == null)
        this.contents = Collection.collectionFromPath(this.schema, [key], value);
      else if (assertCollection(this.contents))
        this.contents.set(key, value);
    }
    setIn(path, value) {
      if (Collection.isEmptyPath(path))
        this.contents = value;
      else if (this.contents == null)
        this.contents = Collection.collectionFromPath(this.schema, Array.from(path), value);
      else if (assertCollection(this.contents))
        this.contents.setIn(path, value);
    }
    setSchema(version, options = {}) {
      if (typeof version === "number")
        version = String(version);
      let opt;
      switch (version) {
        case "1.1":
          if (this.directives)
            this.directives.yaml.version = "1.1";
          else
            this.directives = new directives.Directives({ version: "1.1" });
          opt = { resolveKnownTags: !1, schema: "yaml-1.1" };
          break;
        case "1.2":
        case "next":
          if (this.directives)
            this.directives.yaml.version = version;
          else
            this.directives = new directives.Directives({ version });
          opt = { resolveKnownTags: !0, schema: "core" };
          break;
        case null:
          if (this.directives)
            delete this.directives;
          opt = null;
          break;
        default: {
          let sv = JSON.stringify(version);
          throw Error(`Expected '1.1', '1.2' or null as first argument, but found: ${sv}`);
        }
      }
      if (options.schema instanceof Object)
        this.schema = options.schema;
      else if (opt)
        this.schema = new Schema.Schema(Object.assign(opt, options));
      else
        throw Error("With a null YAML version, the { schema: Schema } option is required");
    }
    toJS({ json, jsonArg, mapAsMap, maxAliasCount, onAnchor, reviver } = {}) {
      let ctx = {
        anchors: /* @__PURE__ */ new Map,
        doc: this,
        keep: !json,
        mapAsMap: mapAsMap === !0,
        mapKeyWarned: !1,
        maxAliasCount: typeof maxAliasCount === "number" ? maxAliasCount : 100
      }, res = toJS.toJS(this.contents, jsonArg ?? "", ctx);
      if (typeof onAnchor === "function")
        for (let { count, res } of ctx.anchors.values())
          onAnchor(res, count);
      return typeof reviver === "function" ? applyReviver.applyReviver(reviver, { "": res }, "", res) : res;
    }
    toJSON(jsonArg, onAnchor) {
      return this.toJS({ json: !0, jsonArg, mapAsMap: !1, onAnchor });
    }
    toString(options = {}) {
      if (this.errors.length > 0)
        throw Error("Document with errors cannot be stringified");
      if ("indent" in options && (!Number.isInteger(options.indent) || Number(options.indent) <= 0)) {
        let s = JSON.stringify(options.indent);
        throw Error(`"indent" option must be a positive integer, not ${s}`);
      }
      return stringifyDocument.stringifyDocument(this, options);
    }
  }
  function assertCollection(contents) {
    if (identity.isCollection(contents))
      return !0;
    throw Error("Expected a YAML collection as document contents");
  }
  exports.Document = Document;
});

// node_modules/yaml/dist/errors.js
var require_errors = __commonJS(function(exports) {
  class YAMLError extends Error {
    constructor(name, pos, code, message) {
      super();
      this.name = name, this.code = code, this.message = message, this.pos = pos;
    }
  }

  class YAMLParseError extends YAMLError {
    constructor(pos, code, message) {
      super("YAMLParseError", pos, code, message);
    }
  }

  class YAMLWarning extends YAMLError {
    constructor(pos, code, message) {
      super("YAMLWarning", pos, code, message);
    }
  }
  var prettifyError = (src, lc) => (error) => {
    if (error.pos[0] === -1)
      return;
    error.linePos = error.pos.map((pos) => lc.linePos(pos));
    let { line, col } = error.linePos[0];
    error.message += ` at line ${line}, column ${col}`;
    let ci = col - 1, lineStr = src.substring(lc.lineStarts[line - 1], lc.lineStarts[line]).replace(/[\n\r]+$/, "");
    if (ci >= 60 && lineStr.length > 80) {
      let trimStart = Math.min(ci - 39, lineStr.length - 79);
      lineStr = "…" + lineStr.substring(trimStart), ci -= trimStart - 1;
    }
    if (lineStr.length > 80)
      lineStr = lineStr.substring(0, 79) + "…";
    if (line > 1 && /^ *$/.test(lineStr.substring(0, ci))) {
      let prev = src.substring(lc.lineStarts[line - 2], lc.lineStarts[line - 1]);
      if (prev.length > 80)
        prev = prev.substring(0, 79) + `…
`;
      lineStr = prev + lineStr;
    }
    if (/[^ ]/.test(lineStr)) {
      let count = 1, end = error.linePos[1];
      if (end?.line === line && end.col > col)
        count = Math.max(1, Math.min(end.col - col, 80 - ci));
      let pointer = " ".repeat(ci) + "^".repeat(count);
      error.message += `:

${lineStr}
${pointer}
`;
    }
  };
  exports.YAMLError = YAMLError;
  exports.YAMLParseError = YAMLParseError;
  exports.YAMLWarning = YAMLWarning;
  exports.prettifyError = prettifyError;
});

// node_modules/yaml/dist/compose/resolve-props.js
var require_resolve_props = __commonJS(function(exports) {
  function resolveProps(tokens, { flow, indicator, next, offset, onError, parentIndent, startOnNewline }) {
    let spaceBefore = !1, atNewline = startOnNewline, hasSpace = startOnNewline, comment = "", commentSep = "", hasNewline = !1, reqSpace = !1, tab = null, anchor = null, tag = null, newlineAfterProp = null, comma = null, found = null, start = null;
    for (let token of tokens) {
      if (reqSpace) {
        if (token.type !== "space" && token.type !== "newline" && token.type !== "comma")
          onError(token.offset, "MISSING_CHAR", "Tags and anchors must be separated from the next token by white space");
        reqSpace = !1;
      }
      if (tab) {
        if (atNewline && token.type !== "comment" && token.type !== "newline")
          onError(tab, "TAB_AS_INDENT", "Tabs are not allowed as indentation");
        tab = null;
      }
      switch (token.type) {
        case "space":
          if (!flow && (indicator !== "doc-start" || next?.type !== "flow-collection") && token.source.includes("\t"))
            tab = token;
          hasSpace = !0;
          break;
        case "comment": {
          if (!hasSpace)
            onError(token, "MISSING_CHAR", "Comments must be separated from other tokens by white space characters");
          let cb = token.source.substring(1) || " ";
          if (!comment)
            comment = cb;
          else
            comment += commentSep + cb;
          commentSep = "", atNewline = !1;
          break;
        }
        case "newline":
          if (atNewline) {
            if (comment)
              comment += token.source;
            else if (!found || indicator !== "seq-item-ind")
              spaceBefore = !0;
          } else
            commentSep += token.source;
          if (atNewline = !0, hasNewline = !0, anchor || tag)
            newlineAfterProp = token;
          hasSpace = !0;
          break;
        case "anchor":
          if (anchor)
            onError(token, "MULTIPLE_ANCHORS", "A node can have at most one anchor");
          if (token.source.endsWith(":"))
            onError(token.offset + token.source.length - 1, "BAD_ALIAS", "Anchor ending in : is ambiguous", !0);
          anchor = token, start ?? (start = token.offset), atNewline = !1, hasSpace = !1, reqSpace = !0;
          break;
        case "tag": {
          if (tag)
            onError(token, "MULTIPLE_TAGS", "A node can have at most one tag");
          tag = token, start ?? (start = token.offset), atNewline = !1, hasSpace = !1, reqSpace = !0;
          break;
        }
        case indicator:
          if (anchor || tag)
            onError(token, "BAD_PROP_ORDER", `Anchors and tags must be after the ${token.source} indicator`);
          if (found)
            onError(token, "UNEXPECTED_TOKEN", `Unexpected ${token.source} in ${flow ?? "collection"}`);
          found = token, atNewline = indicator === "seq-item-ind" || indicator === "explicit-key-ind", hasSpace = !1;
          break;
        case "comma":
          if (flow) {
            if (comma)
              onError(token, "UNEXPECTED_TOKEN", `Unexpected , in ${flow}`);
            comma = token, atNewline = !1, hasSpace = !1;
            break;
          }
        default:
          onError(token, "UNEXPECTED_TOKEN", `Unexpected ${token.type} token`), atNewline = !1, hasSpace = !1;
      }
    }
    let last = tokens[tokens.length - 1], end = last ? last.offset + last.source.length : offset;
    if (reqSpace && next && next.type !== "space" && next.type !== "newline" && next.type !== "comma" && (next.type !== "scalar" || next.source !== ""))
      onError(next.offset, "MISSING_CHAR", "Tags and anchors must be separated from the next token by white space");
    if (tab && (atNewline && tab.indent <= parentIndent || next?.type === "block-map" || next?.type === "block-seq"))
      onError(tab, "TAB_AS_INDENT", "Tabs are not allowed as indentation");
    return {
      comma,
      found,
      spaceBefore,
      comment,
      hasNewline,
      anchor,
      tag,
      newlineAfterProp,
      end,
      start: start ?? end
    };
  }
  exports.resolveProps = resolveProps;
});

// node_modules/yaml/dist/compose/util-contains-newline.js
var require_util_contains_newline = __commonJS(function(exports) {
  function containsNewline(key) {
    if (!key)
      return null;
    switch (key.type) {
      case "alias":
      case "scalar":
      case "double-quoted-scalar":
      case "single-quoted-scalar":
        if (key.source.includes(`
`))
          return !0;
        if (key.end) {
          for (let st of key.end)
            if (st.type === "newline")
              return !0;
        }
        return !1;
      case "flow-collection":
        for (let it of key.items) {
          for (let st of it.start)
            if (st.type === "newline")
              return !0;
          if (it.sep) {
            for (let st of it.sep)
              if (st.type === "newline")
                return !0;
          }
          if (containsNewline(it.key) || containsNewline(it.value))
            return !0;
        }
        return !1;
      default:
        return !0;
    }
  }
  exports.containsNewline = containsNewline;
});

// node_modules/yaml/dist/compose/util-flow-indent-check.js
var require_util_flow_indent_check = __commonJS(function(exports) {
  var utilContainsNewline = require_util_contains_newline();
  function flowIndentCheck(indent, fc, onError) {
    if (fc?.type === "flow-collection") {
      let end = fc.end[0];
      if (end.indent === indent && (end.source === "]" || end.source === "}") && utilContainsNewline.containsNewline(fc))
        onError(end, "BAD_INDENT", "Flow end indicator should be more indented than parent", !0);
    }
  }
  exports.flowIndentCheck = flowIndentCheck;
});

// node_modules/yaml/dist/compose/util-map-includes.js
var require_util_map_includes = __commonJS(function(exports) {
  var identity = require_identity();
  function mapIncludes(ctx, items, search) {
    let { uniqueKeys } = ctx.options;
    if (uniqueKeys === !1)
      return !1;
    let isEqual = typeof uniqueKeys === "function" ? uniqueKeys : (a, b) => a === b || identity.isScalar(a) && identity.isScalar(b) && a.value === b.value;
    return items.some((pair) => isEqual(pair.key, search));
  }
  exports.mapIncludes = mapIncludes;
});

// node_modules/yaml/dist/compose/resolve-block-map.js
var require_resolve_block_map = __commonJS(function(exports) {
  var Pair = require_Pair(), YAMLMap = require_YAMLMap(), resolveProps = require_resolve_props(), utilContainsNewline = require_util_contains_newline(), utilFlowIndentCheck = require_util_flow_indent_check(), utilMapIncludes = require_util_map_includes(), startColMsg = "All mapping items must start at the same column";
  function resolveBlockMap({ composeNode, composeEmptyNode }, ctx, bm, onError, tag) {
    let map = new (tag?.nodeClass ?? YAMLMap.YAMLMap)(ctx.schema);
    if (ctx.atRoot)
      ctx.atRoot = !1;
    let offset = bm.offset, commentEnd = null;
    for (let collItem of bm.items) {
      let { start, key, sep, value } = collItem, keyProps = resolveProps.resolveProps(start, {
        indicator: "explicit-key-ind",
        next: key ?? sep?.[0],
        offset,
        onError,
        parentIndent: bm.indent,
        startOnNewline: !0
      }), implicitKey = !keyProps.found;
      if (implicitKey) {
        if (key) {
          if (key.type === "block-seq")
            onError(offset, "BLOCK_AS_IMPLICIT_KEY", "A block sequence may not be used as an implicit map key");
          else if ("indent" in key && key.indent !== bm.indent)
            onError(offset, "BAD_INDENT", startColMsg);
        }
        if (!keyProps.anchor && !keyProps.tag && !sep) {
          if (commentEnd = keyProps.end, keyProps.comment)
            if (map.comment)
              map.comment += `
` + keyProps.comment;
            else
              map.comment = keyProps.comment;
          continue;
        }
        if (keyProps.newlineAfterProp || utilContainsNewline.containsNewline(key))
          onError(key ?? start[start.length - 1], "MULTILINE_IMPLICIT_KEY", "Implicit keys need to be on a single line");
      } else if (keyProps.found?.indent !== bm.indent)
        onError(offset, "BAD_INDENT", startColMsg);
      ctx.atKey = !0;
      let keyStart = keyProps.end, keyNode = key ? composeNode(ctx, key, keyProps, onError) : composeEmptyNode(ctx, keyStart, start, null, keyProps, onError);
      if (ctx.schema.compat)
        utilFlowIndentCheck.flowIndentCheck(bm.indent, key, onError);
      if (ctx.atKey = !1, utilMapIncludes.mapIncludes(ctx, map.items, keyNode))
        onError(keyStart, "DUPLICATE_KEY", "Map keys must be unique");
      let valueProps = resolveProps.resolveProps(sep ?? [], {
        indicator: "map-value-ind",
        next: value,
        offset: keyNode.range[2],
        onError,
        parentIndent: bm.indent,
        startOnNewline: !key || key.type === "block-scalar"
      });
      if (offset = valueProps.end, valueProps.found) {
        if (implicitKey) {
          if (value?.type === "block-map" && !valueProps.hasNewline)
            onError(offset, "BLOCK_AS_IMPLICIT_KEY", "Nested mappings are not allowed in compact mappings");
          if (ctx.options.strict && keyProps.start < valueProps.found.offset - 1024)
            onError(keyNode.range, "KEY_OVER_1024_CHARS", "The : indicator must be at most 1024 chars after the start of an implicit block mapping key");
        }
        let valueNode = value ? composeNode(ctx, value, valueProps, onError) : composeEmptyNode(ctx, offset, sep, null, valueProps, onError);
        if (ctx.schema.compat)
          utilFlowIndentCheck.flowIndentCheck(bm.indent, value, onError);
        offset = valueNode.range[2];
        let pair = new Pair.Pair(keyNode, valueNode);
        if (ctx.options.keepSourceTokens)
          pair.srcToken = collItem;
        map.items.push(pair);
      } else {
        if (implicitKey)
          onError(keyNode.range, "MISSING_CHAR", "Implicit map keys need to be followed by map values");
        if (valueProps.comment)
          if (keyNode.comment)
            keyNode.comment += `
` + valueProps.comment;
          else
            keyNode.comment = valueProps.comment;
        let pair = new Pair.Pair(keyNode);
        if (ctx.options.keepSourceTokens)
          pair.srcToken = collItem;
        map.items.push(pair);
      }
    }
    if (commentEnd && commentEnd < offset)
      onError(commentEnd, "IMPOSSIBLE", "Map comment with trailing content");
    return map.range = [bm.offset, offset, commentEnd ?? offset], map;
  }
  exports.resolveBlockMap = resolveBlockMap;
});

// node_modules/yaml/dist/compose/resolve-block-seq.js
var require_resolve_block_seq = __commonJS(function(exports) {
  var YAMLSeq = require_YAMLSeq(), resolveProps = require_resolve_props(), utilFlowIndentCheck = require_util_flow_indent_check();
  function resolveBlockSeq({ composeNode, composeEmptyNode }, ctx, bs, onError, tag) {
    let seq = new (tag?.nodeClass ?? YAMLSeq.YAMLSeq)(ctx.schema);
    if (ctx.atRoot)
      ctx.atRoot = !1;
    if (ctx.atKey)
      ctx.atKey = !1;
    let offset = bs.offset, commentEnd = null;
    for (let { start, value } of bs.items) {
      let props = resolveProps.resolveProps(start, {
        indicator: "seq-item-ind",
        next: value,
        offset,
        onError,
        parentIndent: bs.indent,
        startOnNewline: !0
      });
      if (!props.found)
        if (props.anchor || props.tag || value)
          if (value?.type === "block-seq")
            onError(props.end, "BAD_INDENT", "All sequence items must start at the same column");
          else
            onError(offset, "MISSING_CHAR", "Sequence item without - indicator");
        else {
          if (commentEnd = props.end, props.comment)
            seq.comment = props.comment;
          continue;
        }
      let node = value ? composeNode(ctx, value, props, onError) : composeEmptyNode(ctx, props.end, start, null, props, onError);
      if (ctx.schema.compat)
        utilFlowIndentCheck.flowIndentCheck(bs.indent, value, onError);
      offset = node.range[2], seq.items.push(node);
    }
    return seq.range = [bs.offset, offset, commentEnd ?? offset], seq;
  }
  exports.resolveBlockSeq = resolveBlockSeq;
});

// node_modules/yaml/dist/compose/resolve-end.js
var require_resolve_end = __commonJS(function(exports) {
  function resolveEnd(end, offset, reqSpace, onError) {
    let comment = "";
    if (end) {
      let hasSpace = !1, sep = "";
      for (let token of end) {
        let { source, type } = token;
        switch (type) {
          case "space":
            hasSpace = !0;
            break;
          case "comment": {
            if (reqSpace && !hasSpace)
              onError(token, "MISSING_CHAR", "Comments must be separated from other tokens by white space characters");
            let cb = source.substring(1) || " ";
            if (!comment)
              comment = cb;
            else
              comment += sep + cb;
            sep = "";
            break;
          }
          case "newline":
            if (comment)
              sep += source;
            hasSpace = !0;
            break;
          default:
            onError(token, "UNEXPECTED_TOKEN", `Unexpected ${type} at node end`);
        }
        offset += source.length;
      }
    }
    return { comment, offset };
  }
  exports.resolveEnd = resolveEnd;
});

// node_modules/yaml/dist/compose/resolve-flow-collection.js
var require_resolve_flow_collection = __commonJS(function(exports) {
  var identity = require_identity(), Pair = require_Pair(), YAMLMap = require_YAMLMap(), YAMLSeq = require_YAMLSeq(), resolveEnd = require_resolve_end(), resolveProps = require_resolve_props(), utilContainsNewline = require_util_contains_newline(), utilMapIncludes = require_util_map_includes(), blockMsg = "Block collections are not allowed within flow collections", isBlock = (token) => token && (token.type === "block-map" || token.type === "block-seq");
  function resolveFlowCollection({ composeNode, composeEmptyNode }, ctx, fc, onError, tag) {
    let isMap = fc.start.source === "{", fcName = isMap ? "flow map" : "flow sequence", coll = new (tag?.nodeClass ?? (isMap ? YAMLMap.YAMLMap : YAMLSeq.YAMLSeq))(ctx.schema);
    coll.flow = !0;
    let atRoot = ctx.atRoot;
    if (atRoot)
      ctx.atRoot = !1;
    if (ctx.atKey)
      ctx.atKey = !1;
    let offset = fc.offset + fc.start.source.length;
    for (let i = 0;i < fc.items.length; ++i) {
      let collItem = fc.items[i], { start, key, sep, value } = collItem, props = resolveProps.resolveProps(start, {
        flow: fcName,
        indicator: "explicit-key-ind",
        next: key ?? sep?.[0],
        offset,
        onError,
        parentIndent: fc.indent,
        startOnNewline: !1
      });
      if (!props.found) {
        if (!props.anchor && !props.tag && !sep && !value) {
          if (i === 0 && props.comma)
            onError(props.comma, "UNEXPECTED_TOKEN", `Unexpected , in ${fcName}`);
          else if (i < fc.items.length - 1)
            onError(props.start, "UNEXPECTED_TOKEN", `Unexpected empty item in ${fcName}`);
          if (props.comment)
            if (coll.comment)
              coll.comment += `
` + props.comment;
            else
              coll.comment = props.comment;
          offset = props.end;
          continue;
        }
        if (!isMap && ctx.options.strict && utilContainsNewline.containsNewline(key))
          onError(key, "MULTILINE_IMPLICIT_KEY", "Implicit keys of flow sequence pairs need to be on a single line");
      }
      if (i === 0) {
        if (props.comma)
          onError(props.comma, "UNEXPECTED_TOKEN", `Unexpected , in ${fcName}`);
      } else {
        if (!props.comma)
          onError(props.start, "MISSING_CHAR", `Missing , between ${fcName} items`);
        if (props.comment) {
          let prevItemComment = "";
          loop:
            for (let st of start)
              switch (st.type) {
                case "comma":
                case "space":
                  break;
                case "comment":
                  prevItemComment = st.source.substring(1);
                  break loop;
                default:
                  break loop;
              }
          if (prevItemComment) {
            let prev = coll.items[coll.items.length - 1];
            if (identity.isPair(prev))
              prev = prev.value ?? prev.key;
            if (prev.comment)
              prev.comment += `
` + prevItemComment;
            else
              prev.comment = prevItemComment;
            props.comment = props.comment.substring(prevItemComment.length + 1);
          }
        }
      }
      if (!isMap && !sep && !props.found) {
        let valueNode = value ? composeNode(ctx, value, props, onError) : composeEmptyNode(ctx, props.end, sep, null, props, onError);
        if (coll.items.push(valueNode), offset = valueNode.range[2], isBlock(value))
          onError(valueNode.range, "BLOCK_IN_FLOW", blockMsg);
      } else {
        ctx.atKey = !0;
        let keyStart = props.end, keyNode = key ? composeNode(ctx, key, props, onError) : composeEmptyNode(ctx, keyStart, start, null, props, onError);
        if (isBlock(key))
          onError(keyNode.range, "BLOCK_IN_FLOW", blockMsg);
        ctx.atKey = !1;
        let valueProps = resolveProps.resolveProps(sep ?? [], {
          flow: fcName,
          indicator: "map-value-ind",
          next: value,
          offset: keyNode.range[2],
          onError,
          parentIndent: fc.indent,
          startOnNewline: !1
        });
        if (valueProps.found) {
          if (!isMap && !props.found && ctx.options.strict) {
            if (sep)
              for (let st of sep) {
                if (st === valueProps.found)
                  break;
                if (st.type === "newline") {
                  onError(st, "MULTILINE_IMPLICIT_KEY", "Implicit keys of flow sequence pairs need to be on a single line");
                  break;
                }
              }
            if (props.start < valueProps.found.offset - 1024)
              onError(valueProps.found, "KEY_OVER_1024_CHARS", "The : indicator must be at most 1024 chars after the start of an implicit flow sequence key");
          }
        } else if (value)
          if ("source" in value && value.source?.[0] === ":")
            onError(value, "MISSING_CHAR", `Missing space after : in ${fcName}`);
          else
            onError(valueProps.start, "MISSING_CHAR", `Missing , or : between ${fcName} items`);
        let valueNode = value ? composeNode(ctx, value, valueProps, onError) : valueProps.found ? composeEmptyNode(ctx, valueProps.end, sep, null, valueProps, onError) : null;
        if (valueNode) {
          if (isBlock(value))
            onError(valueNode.range, "BLOCK_IN_FLOW", blockMsg);
        } else if (valueProps.comment)
          if (keyNode.comment)
            keyNode.comment += `
` + valueProps.comment;
          else
            keyNode.comment = valueProps.comment;
        let pair = new Pair.Pair(keyNode, valueNode);
        if (ctx.options.keepSourceTokens)
          pair.srcToken = collItem;
        if (isMap) {
          let map = coll;
          if (utilMapIncludes.mapIncludes(ctx, map.items, keyNode))
            onError(keyStart, "DUPLICATE_KEY", "Map keys must be unique");
          map.items.push(pair);
        } else {
          let map = new YAMLMap.YAMLMap(ctx.schema);
          map.flow = !0, map.items.push(pair);
          let endRange = (valueNode ?? keyNode).range;
          map.range = [keyNode.range[0], endRange[1], endRange[2]], coll.items.push(map);
        }
        offset = valueNode ? valueNode.range[2] : valueProps.end;
      }
    }
    let expectedEnd = isMap ? "}" : "]", [ce, ...ee] = fc.end, cePos = offset;
    if (ce?.source === expectedEnd)
      cePos = ce.offset + ce.source.length;
    else {
      let name = fcName[0].toUpperCase() + fcName.substring(1), msg = atRoot ? `${name} must end with a ${expectedEnd}` : `${name} in block collection must be sufficiently indented and end with a ${expectedEnd}`;
      if (onError(offset, atRoot ? "MISSING_CHAR" : "BAD_INDENT", msg), ce && ce.source.length !== 1)
        ee.unshift(ce);
    }
    if (ee.length > 0) {
      let end = resolveEnd.resolveEnd(ee, cePos, ctx.options.strict, onError);
      if (end.comment)
        if (coll.comment)
          coll.comment += `
` + end.comment;
        else
          coll.comment = end.comment;
      coll.range = [fc.offset, cePos, end.offset];
    } else
      coll.range = [fc.offset, cePos, cePos];
    return coll;
  }
  exports.resolveFlowCollection = resolveFlowCollection;
});

// node_modules/yaml/dist/compose/compose-collection.js
var require_compose_collection = __commonJS(function(exports) {
  var identity = require_identity(), Scalar = require_Scalar(), YAMLMap = require_YAMLMap(), YAMLSeq = require_YAMLSeq(), resolveBlockMap = require_resolve_block_map(), resolveBlockSeq = require_resolve_block_seq(), resolveFlowCollection = require_resolve_flow_collection();
  function resolveCollection(CN, ctx, token, onError, tagName, tag) {
    let coll = token.type === "block-map" ? resolveBlockMap.resolveBlockMap(CN, ctx, token, onError, tag) : token.type === "block-seq" ? resolveBlockSeq.resolveBlockSeq(CN, ctx, token, onError, tag) : resolveFlowCollection.resolveFlowCollection(CN, ctx, token, onError, tag), Coll = coll.constructor;
    if (tagName === "!" || tagName === Coll.tagName)
      return coll.tag = Coll.tagName, coll;
    if (tagName)
      coll.tag = tagName;
    return coll;
  }
  function composeCollection(CN, ctx, token, props, onError) {
    let tagToken = props.tag, tagName = !tagToken ? null : ctx.directives.tagName(tagToken.source, (msg) => onError(tagToken, "TAG_RESOLVE_FAILED", msg));
    if (token.type === "block-seq") {
      let { anchor, newlineAfterProp: nl } = props, lastProp = anchor && tagToken ? anchor.offset > tagToken.offset ? anchor : tagToken : anchor ?? tagToken;
      if (lastProp && (!nl || nl.offset < lastProp.offset))
        onError(lastProp, "MISSING_CHAR", "Missing newline after block sequence props");
    }
    let expType = token.type === "block-map" ? "map" : token.type === "block-seq" ? "seq" : token.start.source === "{" ? "map" : "seq";
    if (!tagToken || !tagName || tagName === "!" || tagName === YAMLMap.YAMLMap.tagName && expType === "map" || tagName === YAMLSeq.YAMLSeq.tagName && expType === "seq")
      return resolveCollection(CN, ctx, token, onError, tagName);
    let tag = ctx.schema.tags.find((t) => t.tag === tagName && t.collection === expType);
    if (!tag) {
      let kt = ctx.schema.knownTags[tagName];
      if (kt?.collection === expType)
        ctx.schema.tags.push(Object.assign({}, kt, { default: !1 })), tag = kt;
      else {
        if (kt)
          onError(tagToken, "BAD_COLLECTION_TYPE", `${kt.tag} used for ${expType} collection, but expects ${kt.collection ?? "scalar"}`, !0);
        else
          onError(tagToken, "TAG_RESOLVE_FAILED", `Unresolved tag: ${tagName}`, !0);
        return resolveCollection(CN, ctx, token, onError, tagName);
      }
    }
    let coll = resolveCollection(CN, ctx, token, onError, tagName, tag), res = tag.resolve?.(coll, (msg) => onError(tagToken, "TAG_RESOLVE_FAILED", msg), ctx.options) ?? coll, node = identity.isNode(res) ? res : new Scalar.Scalar(res);
    if (node.range = coll.range, node.tag = tagName, tag?.format)
      node.format = tag.format;
    return node;
  }
  exports.composeCollection = composeCollection;
});

// node_modules/yaml/dist/compose/resolve-block-scalar.js
var require_resolve_block_scalar = __commonJS(function(exports) {
  var Scalar = require_Scalar();
  function resolveBlockScalar(ctx, scalar, onError) {
    let start = scalar.offset, header = parseBlockScalarHeader(scalar, ctx.options.strict, onError);
    if (!header)
      return { value: "", type: null, comment: "", range: [start, start, start] };
    let type = header.mode === ">" ? Scalar.Scalar.BLOCK_FOLDED : Scalar.Scalar.BLOCK_LITERAL, lines = scalar.source ? splitLines(scalar.source) : [], chompStart = lines.length;
    for (let i = lines.length - 1;i >= 0; --i) {
      let content = lines[i][1];
      if (content === "" || content === "\r")
        chompStart = i;
      else
        break;
    }
    if (chompStart === 0) {
      let value = header.chomp === "+" && lines.length > 0 ? `
`.repeat(Math.max(1, lines.length - 1)) : "", end = start + header.length;
      if (scalar.source)
        end += scalar.source.length;
      return { value, type, comment: header.comment, range: [start, end, end] };
    }
    let trimIndent = scalar.indent + header.indent, offset = scalar.offset + header.length, contentStart = 0;
    for (let i = 0;i < chompStart; ++i) {
      let [indent, content] = lines[i];
      if (content === "" || content === "\r") {
        if (header.indent === 0 && indent.length > trimIndent)
          trimIndent = indent.length;
      } else {
        if (indent.length < trimIndent)
          onError(offset + indent.length, "MISSING_CHAR", "Block scalars with more-indented leading empty lines must use an explicit indentation indicator");
        if (header.indent === 0)
          trimIndent = indent.length;
        if (contentStart = i, trimIndent === 0 && !ctx.atRoot)
          onError(offset, "BAD_INDENT", "Block scalar values in collections must be indented");
        break;
      }
      offset += indent.length + content.length + 1;
    }
    for (let i = lines.length - 1;i >= chompStart; --i)
      if (lines[i][0].length > trimIndent)
        chompStart = i + 1;
    let value = "", sep = "", prevMoreIndented = !1;
    for (let i = 0;i < contentStart; ++i)
      value += lines[i][0].slice(trimIndent) + `
`;
    for (let i = contentStart;i < chompStart; ++i) {
      let [indent, content] = lines[i];
      offset += indent.length + content.length + 1;
      let crlf = content[content.length - 1] === "\r";
      if (crlf)
        content = content.slice(0, -1);
      if (content && indent.length < trimIndent) {
        let message = `Block scalar lines must not be less indented than their ${header.indent ? "explicit indentation indicator" : "first line"}`;
        onError(offset - content.length - (crlf ? 2 : 1), "BAD_INDENT", message), indent = "";
      }
      if (type === Scalar.Scalar.BLOCK_LITERAL)
        value += sep + indent.slice(trimIndent) + content, sep = `
`;
      else if (indent.length > trimIndent || content[0] === "\t") {
        if (sep === " ")
          sep = `
`;
        else if (!prevMoreIndented && sep === `
`)
          sep = `

`;
        value += sep + indent.slice(trimIndent) + content, sep = `
`, prevMoreIndented = !0;
      } else if (content === "")
        if (sep === `
`)
          value += `
`;
        else
          sep = `
`;
      else
        value += sep + content, sep = " ", prevMoreIndented = !1;
    }
    switch (header.chomp) {
      case "-":
        break;
      case "+":
        for (let i = chompStart;i < lines.length; ++i)
          value += `
` + lines[i][0].slice(trimIndent);
        if (value[value.length - 1] !== `
`)
          value += `
`;
        break;
      default:
        value += `
`;
    }
    let end = start + header.length + scalar.source.length;
    return { value, type, comment: header.comment, range: [start, end, end] };
  }
  function parseBlockScalarHeader({ offset, props }, strict, onError) {
    if (props[0].type !== "block-scalar-header")
      return onError(props[0], "IMPOSSIBLE", "Block scalar header not found"), null;
    let { source } = props[0], mode = source[0], indent = 0, chomp = "", error = -1;
    for (let i = 1;i < source.length; ++i) {
      let ch = source[i];
      if (!chomp && (ch === "-" || ch === "+"))
        chomp = ch;
      else {
        let n = Number(ch);
        if (!indent && n)
          indent = n;
        else if (error === -1)
          error = offset + i;
      }
    }
    if (error !== -1)
      onError(error, "UNEXPECTED_TOKEN", `Block scalar header includes extra characters: ${source}`);
    let hasSpace = !1, comment = "", length = source.length;
    for (let i = 1;i < props.length; ++i) {
      let token = props[i];
      switch (token.type) {
        case "space":
          hasSpace = !0;
        case "newline":
          length += token.source.length;
          break;
        case "comment":
          if (strict && !hasSpace)
            onError(token, "MISSING_CHAR", "Comments must be separated from other tokens by white space characters");
          length += token.source.length, comment = token.source.substring(1);
          break;
        case "error":
          onError(token, "UNEXPECTED_TOKEN", token.message), length += token.source.length;
          break;
        default: {
          let message = `Unexpected token in block scalar header: ${token.type}`;
          onError(token, "UNEXPECTED_TOKEN", message);
          let ts = token.source;
          if (ts && typeof ts === "string")
            length += ts.length;
        }
      }
    }
    return { mode, indent, chomp, comment, length };
  }
  function splitLines(source) {
    let split = source.split(/\n( *)/), first = split[0], m = first.match(/^( *)/), lines = [m?.[1] ? [m[1], first.slice(m[1].length)] : ["", first]];
    for (let i = 1;i < split.length; i += 2)
      lines.push([split[i], split[i + 1]]);
    return lines;
  }
  exports.resolveBlockScalar = resolveBlockScalar;
});

// node_modules/yaml/dist/compose/resolve-flow-scalar.js
var require_resolve_flow_scalar = __commonJS(function(exports) {
  var Scalar = require_Scalar(), resolveEnd = require_resolve_end();
  function resolveFlowScalar(scalar, strict, onError) {
    let { offset, type, source, end } = scalar, _type, value, _onError = (rel, code, msg) => onError(offset + rel, code, msg);
    switch (type) {
      case "scalar":
        _type = Scalar.Scalar.PLAIN, value = plainValue(source, _onError);
        break;
      case "single-quoted-scalar":
        _type = Scalar.Scalar.QUOTE_SINGLE, value = singleQuotedValue(source, _onError);
        break;
      case "double-quoted-scalar":
        _type = Scalar.Scalar.QUOTE_DOUBLE, value = doubleQuotedValue(source, _onError);
        break;
      default:
        return onError(scalar, "UNEXPECTED_TOKEN", `Expected a flow scalar value, but found: ${type}`), {
          value: "",
          type: null,
          comment: "",
          range: [offset, offset + source.length, offset + source.length]
        };
    }
    let valueEnd = offset + source.length, re = resolveEnd.resolveEnd(end, valueEnd, strict, onError);
    return {
      value,
      type: _type,
      comment: re.comment,
      range: [offset, valueEnd, re.offset]
    };
  }
  function plainValue(source, onError) {
    let badChar = "";
    switch (source[0]) {
      case "\t":
        badChar = "a tab character";
        break;
      case ",":
        badChar = "flow indicator character ,";
        break;
      case "%":
        badChar = "directive indicator character %";
        break;
      case "|":
      case ">": {
        badChar = `block scalar indicator ${source[0]}`;
        break;
      }
      case "@":
      case "`": {
        badChar = `reserved character ${source[0]}`;
        break;
      }
    }
    if (badChar)
      onError(0, "BAD_SCALAR_START", `Plain value cannot start with ${badChar}`);
    return unfoldLines(source);
  }
  function singleQuotedValue(source, onError) {
    if (source[source.length - 1] !== "'" || source.length === 1)
      onError(source.length, "MISSING_CHAR", "Missing closing 'quote");
    return unfoldLines(source.slice(1, -1)).replace(/''/g, "'");
  }
  function unfoldLines(source) {
    let line = /(.*?)\r?\n/sy, match = line.exec(source);
    if (!match)
      return source;
    let trimEnd, trimBoth;
    try {
      trimEnd = new RegExp("(?<![ \t])[ \t]+$"), trimBoth = new RegExp("^[ \t]+|(?<![ \t])[ \t]+$", "g");
    } catch {
      trimEnd = /[ \t]+$/, trimBoth = /^[ \t]+|[ \t]+$/g;
    }
    let res = match[1].replace(trimEnd, ""), sep = " ", pos = line.lastIndex;
    while (match = line.exec(source)) {
      let lm = match[1].replace(trimBoth, "");
      if (lm === "")
        if (sep === `
`)
          res += sep;
        else
          sep = `
`;
      else
        res += sep + lm, sep = " ";
      pos = line.lastIndex;
    }
    let last = /[ \t]*(.*)/sy;
    return last.lastIndex = pos, match = last.exec(source), res + sep + (match?.[1] ?? "");
  }
  function doubleQuotedValue(source, onError) {
    let res = "";
    for (let i = 1;i < source.length - 1; ++i) {
      let ch = source[i];
      if (ch === "\r" && source[i + 1] === `
`)
        continue;
      if (ch === `
`) {
        let { fold, offset } = foldNewline(source, i);
        res += fold, i = offset;
      } else if (ch === "\\") {
        let next = source[++i], cc = escapeCodes[next];
        if (cc)
          res += cc;
        else if (next === `
`) {
          next = source[i + 1];
          while (next === " " || next === "\t")
            next = source[++i + 1];
        } else if (next === "\r" && source[i + 1] === `
`) {
          next = source[++i + 1];
          while (next === " " || next === "\t")
            next = source[++i + 1];
        } else if (next === "x" || next === "u" || next === "U") {
          let length = next === "x" ? 2 : next === "u" ? 4 : 8;
          res += parseCharCode(source, i + 1, length, onError), i += length;
        } else {
          let raw = source.substr(i - 1, 2);
          onError(i - 1, "BAD_DQ_ESCAPE", `Invalid escape sequence ${raw}`), res += raw;
        }
      } else if (ch === " " || ch === "\t") {
        let wsStart = i, next = source[i + 1];
        while (next === " " || next === "\t")
          next = source[++i + 1];
        if (next !== `
` && !(next === "\r" && source[i + 2] === `
`))
          res += i > wsStart ? source.slice(wsStart, i + 1) : ch;
      } else
        res += ch;
    }
    if (source[source.length - 1] !== '"' || source.length === 1)
      onError(source.length, "MISSING_CHAR", 'Missing closing "quote');
    return res;
  }
  function foldNewline(source, offset) {
    let fold = "", ch = source[offset + 1];
    while (ch === " " || ch === "\t" || ch === `
` || ch === "\r") {
      if (ch === "\r" && source[offset + 2] !== `
`)
        break;
      if (ch === `
`)
        fold += `
`;
      offset += 1, ch = source[offset + 1];
    }
    if (!fold)
      fold = " ";
    return { fold, offset };
  }
  var escapeCodes = {
    "0": "\x00",
    a: "\x07",
    b: "\b",
    e: "\x1B",
    f: "\f",
    n: `
`,
    r: "\r",
    t: "\t",
    v: "\v",
    N: "",
    _: " ",
    L: "\u2028",
    P: "\u2029",
    " ": " ",
    '"': '"',
    "/": "/",
    "\\": "\\",
    "\t": "\t"
  };
  function parseCharCode(source, offset, length, onError) {
    let cc = source.substr(offset, length), code = cc.length === length && /^[0-9a-fA-F]+$/.test(cc) ? parseInt(cc, 16) : NaN;
    try {
      return String.fromCodePoint(code);
    } catch {
      let raw = source.substr(offset - 2, length + 2);
      return onError(offset - 2, "BAD_DQ_ESCAPE", `Invalid escape sequence ${raw}`), raw;
    }
  }
  exports.resolveFlowScalar = resolveFlowScalar;
});

// node_modules/yaml/dist/compose/compose-scalar.js
var require_compose_scalar = __commonJS(function(exports) {
  var identity = require_identity(), Scalar = require_Scalar(), resolveBlockScalar = require_resolve_block_scalar(), resolveFlowScalar = require_resolve_flow_scalar();
  function composeScalar(ctx, token, tagToken, onError) {
    let { value, type, comment, range } = token.type === "block-scalar" ? resolveBlockScalar.resolveBlockScalar(ctx, token, onError) : resolveFlowScalar.resolveFlowScalar(token, ctx.options.strict, onError), tagName = tagToken ? ctx.directives.tagName(tagToken.source, (msg) => onError(tagToken, "TAG_RESOLVE_FAILED", msg)) : null, tag;
    if (ctx.options.stringKeys && ctx.atKey)
      tag = ctx.schema[identity.SCALAR];
    else if (tagName)
      tag = findScalarTagByName(ctx.schema, value, tagName, tagToken, onError);
    else if (token.type === "scalar")
      tag = findScalarTagByTest(ctx, value, token, onError);
    else
      tag = ctx.schema[identity.SCALAR];
    let scalar;
    try {
      let res = tag.resolve(value, (msg) => onError(tagToken ?? token, "TAG_RESOLVE_FAILED", msg), ctx.options);
      scalar = identity.isScalar(res) ? res : new Scalar.Scalar(res);
    } catch (error) {
      let msg = error instanceof Error ? error.message : String(error);
      onError(tagToken ?? token, "TAG_RESOLVE_FAILED", msg), scalar = new Scalar.Scalar(value);
    }
    if (scalar.range = range, scalar.source = value, type)
      scalar.type = type;
    if (tagName)
      scalar.tag = tagName;
    if (tag.format)
      scalar.format = tag.format;
    if (comment)
      scalar.comment = comment;
    return scalar;
  }
  function findScalarTagByName(schema, value, tagName, tagToken, onError) {
    if (tagName === "!")
      return schema[identity.SCALAR];
    let matchWithTest = [];
    for (let tag of schema.tags)
      if (!tag.collection && tag.tag === tagName)
        if (tag.default && tag.test)
          matchWithTest.push(tag);
        else
          return tag;
    for (let tag of matchWithTest)
      if (tag.test?.test(value))
        return tag;
    let kt = schema.knownTags[tagName];
    if (kt && !kt.collection)
      return schema.tags.push(Object.assign({}, kt, { default: !1, test: void 0 })), kt;
    return onError(tagToken, "TAG_RESOLVE_FAILED", `Unresolved tag: ${tagName}`, tagName !== "tag:yaml.org,2002:str"), schema[identity.SCALAR];
  }
  function findScalarTagByTest({ atKey, directives, schema }, value, token, onError) {
    let tag = schema.tags.find((tag) => (tag.default === !0 || atKey && tag.default === "key") && tag.test?.test(value)) || schema[identity.SCALAR];
    if (schema.compat) {
      let compat = schema.compat.find((tag) => tag.default && tag.test?.test(value)) ?? schema[identity.SCALAR];
      if (tag.tag !== compat.tag) {
        let ts = directives.tagString(tag.tag), cs = directives.tagString(compat.tag), msg = `Value may be parsed as either ${ts} or ${cs}`;
        onError(token, "TAG_RESOLVE_FAILED", msg, !0);
      }
    }
    return tag;
  }
  exports.composeScalar = composeScalar;
});

// node_modules/yaml/dist/compose/util-empty-scalar-position.js
var require_util_empty_scalar_position = __commonJS(function(exports) {
  function emptyScalarPosition(offset, before, pos) {
    if (before) {
      pos ?? (pos = before.length);
      for (let i = pos - 1;i >= 0; --i) {
        let st = before[i];
        switch (st.type) {
          case "space":
          case "comment":
          case "newline":
            offset -= st.source.length;
            continue;
        }
        st = before[++i];
        while (st?.type === "space")
          offset += st.source.length, st = before[++i];
        break;
      }
    }
    return offset;
  }
  exports.emptyScalarPosition = emptyScalarPosition;
});

// node_modules/yaml/dist/compose/compose-node.js
var require_compose_node = __commonJS(function(exports) {
  var Alias = require_Alias(), identity = require_identity(), composeCollection = require_compose_collection(), composeScalar = require_compose_scalar(), resolveEnd = require_resolve_end(), utilEmptyScalarPosition = require_util_empty_scalar_position(), CN = { composeNode, composeEmptyNode };
  function composeNode(ctx, token, props, onError) {
    let atKey = ctx.atKey, { spaceBefore, comment, anchor, tag } = props, node, isSrcToken = !0;
    switch (token.type) {
      case "alias":
        if (node = composeAlias(ctx, token, onError), anchor || tag)
          onError(token, "ALIAS_PROPS", "An alias node must not specify any properties");
        break;
      case "scalar":
      case "single-quoted-scalar":
      case "double-quoted-scalar":
      case "block-scalar":
        if (node = composeScalar.composeScalar(ctx, token, tag, onError), anchor)
          node.anchor = anchor.source.substring(1);
        break;
      case "block-map":
      case "block-seq":
      case "flow-collection":
        try {
          if (node = composeCollection.composeCollection(CN, ctx, token, props, onError), anchor)
            node.anchor = anchor.source.substring(1);
        } catch (error) {
          let message = error instanceof Error ? error.message : String(error);
          onError(token, "RESOURCE_EXHAUSTION", message);
        }
        break;
      default: {
        let message = token.type === "error" ? token.message : `Unsupported token (type: ${token.type})`;
        onError(token, "UNEXPECTED_TOKEN", message), isSrcToken = !1;
      }
    }
    if (node ?? (node = composeEmptyNode(ctx, token.offset, void 0, null, props, onError)), anchor && node.anchor === "")
      onError(anchor, "BAD_ALIAS", "Anchor cannot be an empty string");
    if (atKey && ctx.options.stringKeys && (!identity.isScalar(node) || typeof node.value !== "string" || node.tag && node.tag !== "tag:yaml.org,2002:str"))
      onError(tag ?? token, "NON_STRING_KEY", "With stringKeys, all keys must be strings");
    if (spaceBefore)
      node.spaceBefore = !0;
    if (comment)
      if (token.type === "scalar" && token.source === "")
        node.comment = comment;
      else
        node.commentBefore = comment;
    if (ctx.options.keepSourceTokens && isSrcToken)
      node.srcToken = token;
    return node;
  }
  function composeEmptyNode(ctx, offset, before, pos, { spaceBefore, comment, anchor, tag, end }, onError) {
    let token = {
      type: "scalar",
      offset: utilEmptyScalarPosition.emptyScalarPosition(offset, before, pos),
      indent: -1,
      source: ""
    }, node = composeScalar.composeScalar(ctx, token, tag, onError);
    if (anchor) {
      if (node.anchor = anchor.source.substring(1), node.anchor === "")
        onError(anchor, "BAD_ALIAS", "Anchor cannot be an empty string");
    }
    if (spaceBefore)
      node.spaceBefore = !0;
    if (comment)
      node.comment = comment, node.range[2] = end;
    return node;
  }
  function composeAlias({ options }, { offset, source, end }, onError) {
    let alias = new Alias.Alias(source.substring(1));
    if (alias.source === "")
      onError(offset, "BAD_ALIAS", "Alias cannot be an empty string");
    if (alias.source.endsWith(":"))
      onError(offset + source.length - 1, "BAD_ALIAS", "Alias ending in : is ambiguous", !0);
    let valueEnd = offset + source.length, re = resolveEnd.resolveEnd(end, valueEnd, options.strict, onError);
    if (alias.range = [offset, valueEnd, re.offset], re.comment)
      alias.comment = re.comment;
    return alias;
  }
  exports.composeEmptyNode = composeEmptyNode;
  exports.composeNode = composeNode;
});

// node_modules/yaml/dist/compose/compose-doc.js
var require_compose_doc = __commonJS(function(exports) {
  var Document = require_Document(), composeNode = require_compose_node(), resolveEnd = require_resolve_end(), resolveProps = require_resolve_props();
  function composeDoc(options, directives, { offset, start, value, end }, onError) {
    let opts = Object.assign({ _directives: directives }, options), doc = new Document.Document(void 0, opts), ctx = {
      atKey: !1,
      atRoot: !0,
      directives: doc.directives,
      options: doc.options,
      schema: doc.schema
    }, props = resolveProps.resolveProps(start, {
      indicator: "doc-start",
      next: value ?? end?.[0],
      offset,
      onError,
      parentIndent: 0,
      startOnNewline: !0
    });
    if (props.found) {
      if (doc.directives.docStart = !0, value && (value.type === "block-map" || value.type === "block-seq") && !props.hasNewline)
        onError(props.end, "MISSING_CHAR", "Block collection cannot start on same line with directives-end marker");
    }
    doc.contents = value ? composeNode.composeNode(ctx, value, props, onError) : composeNode.composeEmptyNode(ctx, props.end, start, null, props, onError);
    let contentEnd = doc.contents.range[2], re = resolveEnd.resolveEnd(end, contentEnd, !1, onError);
    if (re.comment)
      doc.comment = re.comment;
    return doc.range = [offset, contentEnd, re.offset], doc;
  }
  exports.composeDoc = composeDoc;
});

// node_modules/yaml/dist/compose/composer.js
var require_composer = __commonJS(function(exports) {
  var node_process = __require("process"), directives = require_directives(), Document = require_Document(), errors = require_errors(), identity = require_identity(), composeDoc = require_compose_doc(), resolveEnd = require_resolve_end();
  function getErrorPos(src) {
    if (typeof src === "number")
      return [src, src + 1];
    if (Array.isArray(src))
      return src.length === 2 ? src : [src[0], src[1]];
    let { offset, source } = src;
    return [offset, offset + (typeof source === "string" ? source.length : 1)];
  }
  function parsePrelude(prelude) {
    let comment = "", atComment = !1, afterEmptyLine = !1;
    for (let i = 0;i < prelude.length; ++i) {
      let source = prelude[i];
      switch (source[0]) {
        case "#":
          comment += (comment === "" ? "" : afterEmptyLine ? `

` : `
`) + (source.substring(1) || " "), atComment = !0, afterEmptyLine = !1;
          break;
        case "%":
          if (prelude[i + 1]?.[0] !== "#")
            i += 1;
          atComment = !1;
          break;
        default:
          if (!atComment)
            afterEmptyLine = !0;
          atComment = !1;
      }
    }
    return { comment, afterEmptyLine };
  }

  class Composer {
    constructor(options = {}) {
      this.doc = null, this.atDirectives = !1, this.prelude = [], this.errors = [], this.warnings = [], this.onError = (source, code, message, warning) => {
        let pos = getErrorPos(source);
        if (warning)
          this.warnings.push(new errors.YAMLWarning(pos, code, message));
        else
          this.errors.push(new errors.YAMLParseError(pos, code, message));
      }, this.directives = new directives.Directives({ version: options.version || "1.2" }), this.options = options;
    }
    decorate(doc, afterDoc) {
      let { comment, afterEmptyLine } = parsePrelude(this.prelude);
      if (comment) {
        let dc = doc.contents;
        if (afterDoc)
          doc.comment = doc.comment ? `${doc.comment}
${comment}` : comment;
        else if (afterEmptyLine || doc.directives.docStart || !dc)
          doc.commentBefore = comment;
        else if (identity.isCollection(dc) && !dc.flow && dc.items.length > 0) {
          let it = dc.items[0];
          if (identity.isPair(it))
            it = it.key;
          let cb = it.commentBefore;
          it.commentBefore = cb ? `${comment}
${cb}` : comment;
        } else {
          let cb = dc.commentBefore;
          dc.commentBefore = cb ? `${comment}
${cb}` : comment;
        }
      }
      if (afterDoc) {
        for (let i = 0;i < this.errors.length; ++i)
          doc.errors.push(this.errors[i]);
        for (let i = 0;i < this.warnings.length; ++i)
          doc.warnings.push(this.warnings[i]);
      } else
        doc.errors = this.errors, doc.warnings = this.warnings;
      this.prelude = [], this.errors = [], this.warnings = [];
    }
    streamInfo() {
      return {
        comment: parsePrelude(this.prelude).comment,
        directives: this.directives,
        errors: this.errors,
        warnings: this.warnings
      };
    }
    *compose(tokens, forceDoc = !1, endOffset = -1) {
      for (let token of tokens)
        yield* this.next(token);
      yield* this.end(forceDoc, endOffset);
    }
    *next(token) {
      if (node_process.env.LOG_STREAM)
        console.dir(token, { depth: null });
      switch (token.type) {
        case "directive":
          this.directives.add(token.source, (offset, message, warning) => {
            let pos = getErrorPos(token);
            pos[0] += offset, this.onError(pos, "BAD_DIRECTIVE", message, warning);
          }), this.prelude.push(token.source), this.atDirectives = !0;
          break;
        case "document": {
          let doc = composeDoc.composeDoc(this.options, this.directives, token, this.onError);
          if (this.atDirectives && !doc.directives.docStart)
            this.onError(token, "MISSING_CHAR", "Missing directives-end/doc-start indicator line");
          if (this.decorate(doc, !1), this.doc)
            yield this.doc;
          this.doc = doc, this.atDirectives = !1;
          break;
        }
        case "byte-order-mark":
        case "space":
          break;
        case "comment":
        case "newline":
          this.prelude.push(token.source);
          break;
        case "error": {
          let msg = token.source ? `${token.message}: ${JSON.stringify(token.source)}` : token.message, error = new errors.YAMLParseError(getErrorPos(token), "UNEXPECTED_TOKEN", msg);
          if (this.atDirectives || !this.doc)
            this.errors.push(error);
          else
            this.doc.errors.push(error);
          break;
        }
        case "doc-end": {
          if (!this.doc) {
            this.errors.push(new errors.YAMLParseError(getErrorPos(token), "UNEXPECTED_TOKEN", "Unexpected doc-end without preceding document"));
            break;
          }
          this.doc.directives.docEnd = !0;
          let end = resolveEnd.resolveEnd(token.end, token.offset + token.source.length, this.doc.options.strict, this.onError);
          if (this.decorate(this.doc, !0), end.comment) {
            let dc = this.doc.comment;
            this.doc.comment = dc ? `${dc}
${end.comment}` : end.comment;
          }
          this.doc.range[2] = end.offset;
          break;
        }
        default:
          this.errors.push(new errors.YAMLParseError(getErrorPos(token), "UNEXPECTED_TOKEN", `Unsupported token ${token.type}`));
      }
    }
    *end(forceDoc = !1, endOffset = -1) {
      if (this.doc)
        this.decorate(this.doc, !0), yield this.doc, this.doc = null;
      else if (forceDoc) {
        let opts = Object.assign({ _directives: this.directives }, this.options), doc = new Document.Document(void 0, opts);
        if (this.atDirectives)
          this.onError(endOffset, "MISSING_CHAR", "Missing directives-end indicator line");
        doc.range = [0, endOffset, endOffset], this.decorate(doc, !1), yield doc;
      }
    }
  }
  exports.Composer = Composer;
});

// node_modules/yaml/dist/parse/cst-scalar.js
var require_cst_scalar = __commonJS(function(exports) {
  var resolveBlockScalar = require_resolve_block_scalar(), resolveFlowScalar = require_resolve_flow_scalar(), errors = require_errors(), stringifyString = require_stringifyString();
  function resolveAsScalar(token, strict = !0, onError) {
    if (token) {
      let _onError = (pos, code, message) => {
        let offset = typeof pos === "number" ? pos : Array.isArray(pos) ? pos[0] : pos.offset;
        if (onError)
          onError(offset, code, message);
        else
          throw new errors.YAMLParseError([offset, offset + 1], code, message);
      };
      switch (token.type) {
        case "scalar":
        case "single-quoted-scalar":
        case "double-quoted-scalar":
          return resolveFlowScalar.resolveFlowScalar(token, strict, _onError);
        case "block-scalar":
          return resolveBlockScalar.resolveBlockScalar({ options: { strict } }, token, _onError);
      }
    }
    return null;
  }
  function createScalarToken(value, context) {
    let { implicitKey = !1, indent, inFlow = !1, offset = -1, type = "PLAIN" } = context, source = stringifyString.stringifyString({ type, value }, {
      implicitKey,
      indent: indent > 0 ? " ".repeat(indent) : "",
      inFlow,
      options: { blockQuote: !0, lineWidth: -1 }
    }), end = context.end ?? [
      { type: "newline", offset: -1, indent, source: `
` }
    ];
    switch (source[0]) {
      case "|":
      case ">": {
        let he = source.indexOf(`
`), head = source.substring(0, he), body = source.substring(he + 1) + `
`, props = [
          { type: "block-scalar-header", offset, indent, source: head }
        ];
        if (!addEndtoBlockProps(props, end))
          props.push({ type: "newline", offset: -1, indent, source: `
` });
        return { type: "block-scalar", offset, indent, props, source: body };
      }
      case '"':
        return { type: "double-quoted-scalar", offset, indent, source, end };
      case "'":
        return { type: "single-quoted-scalar", offset, indent, source, end };
      default:
        return { type: "scalar", offset, indent, source, end };
    }
  }
  function setScalarValue(token, value, context = {}) {
    let { afterKey = !1, implicitKey = !1, inFlow = !1, type } = context, indent = "indent" in token ? token.indent : null;
    if (afterKey && typeof indent === "number")
      indent += 2;
    if (!type)
      switch (token.type) {
        case "single-quoted-scalar":
          type = "QUOTE_SINGLE";
          break;
        case "double-quoted-scalar":
          type = "QUOTE_DOUBLE";
          break;
        case "block-scalar": {
          let header = token.props[0];
          if (header.type !== "block-scalar-header")
            throw Error("Invalid block scalar header");
          type = header.source[0] === ">" ? "BLOCK_FOLDED" : "BLOCK_LITERAL";
          break;
        }
        default:
          type = "PLAIN";
      }
    let source = stringifyString.stringifyString({ type, value }, {
      implicitKey: implicitKey || indent === null,
      indent: indent !== null && indent > 0 ? " ".repeat(indent) : "",
      inFlow,
      options: { blockQuote: !0, lineWidth: -1 }
    });
    switch (source[0]) {
      case "|":
      case ">":
        setBlockScalarValue(token, source);
        break;
      case '"':
        setFlowScalarValue(token, source, "double-quoted-scalar");
        break;
      case "'":
        setFlowScalarValue(token, source, "single-quoted-scalar");
        break;
      default:
        setFlowScalarValue(token, source, "scalar");
    }
  }
  function setBlockScalarValue(token, source) {
    let he = source.indexOf(`
`), head = source.substring(0, he), body = source.substring(he + 1) + `
`;
    if (token.type === "block-scalar") {
      let header = token.props[0];
      if (header.type !== "block-scalar-header")
        throw Error("Invalid block scalar header");
      header.source = head, token.source = body;
    } else {
      let { offset } = token, indent = "indent" in token ? token.indent : -1, props = [
        { type: "block-scalar-header", offset, indent, source: head }
      ];
      if (!addEndtoBlockProps(props, "end" in token ? token.end : void 0))
        props.push({ type: "newline", offset: -1, indent, source: `
` });
      for (let key of Object.keys(token))
        if (key !== "type" && key !== "offset")
          delete token[key];
      Object.assign(token, { type: "block-scalar", indent, props, source: body });
    }
  }
  function addEndtoBlockProps(props, end) {
    if (end)
      for (let st of end)
        switch (st.type) {
          case "space":
          case "comment":
            props.push(st);
            break;
          case "newline":
            return props.push(st), !0;
        }
    return !1;
  }
  function setFlowScalarValue(token, source, type) {
    switch (token.type) {
      case "scalar":
      case "double-quoted-scalar":
      case "single-quoted-scalar":
        token.type = type, token.source = source;
        break;
      case "block-scalar": {
        let end = token.props.slice(1), oa = source.length;
        if (token.props[0].type === "block-scalar-header")
          oa -= token.props[0].source.length;
        for (let tok of end)
          tok.offset += oa;
        delete token.props, Object.assign(token, { type, source, end });
        break;
      }
      case "block-map":
      case "block-seq": {
        let nl = { type: "newline", offset: token.offset + source.length, indent: token.indent, source: `
` };
        delete token.items, Object.assign(token, { type, source, end: [nl] });
        break;
      }
      default: {
        let indent = "indent" in token ? token.indent : -1, end = "end" in token && Array.isArray(token.end) ? token.end.filter((st) => st.type === "space" || st.type === "comment" || st.type === "newline") : [];
        for (let key of Object.keys(token))
          if (key !== "type" && key !== "offset")
            delete token[key];
        Object.assign(token, { type, indent, source, end });
      }
    }
  }
  exports.createScalarToken = createScalarToken;
  exports.resolveAsScalar = resolveAsScalar;
  exports.setScalarValue = setScalarValue;
});

// node_modules/yaml/dist/parse/cst-stringify.js
var require_cst_stringify = __commonJS(function(exports) {
  var stringify = (cst) => ("type" in cst) ? stringifyToken(cst) : stringifyItem(cst);
  function stringifyToken(token) {
    switch (token.type) {
      case "block-scalar": {
        let res = "";
        for (let tok of token.props)
          res += stringifyToken(tok);
        return res + token.source;
      }
      case "block-map":
      case "block-seq": {
        let res = "";
        for (let item of token.items)
          res += stringifyItem(item);
        return res;
      }
      case "flow-collection": {
        let res = token.start.source;
        for (let item of token.items)
          res += stringifyItem(item);
        for (let st of token.end)
          res += st.source;
        return res;
      }
      case "document": {
        let res = stringifyItem(token);
        if (token.end)
          for (let st of token.end)
            res += st.source;
        return res;
      }
      default: {
        let res = token.source;
        if ("end" in token && token.end)
          for (let st of token.end)
            res += st.source;
        return res;
      }
    }
  }
  function stringifyItem({ start, key, sep, value }) {
    let res = "";
    for (let st of start)
      res += st.source;
    if (key)
      res += stringifyToken(key);
    if (sep)
      for (let st of sep)
        res += st.source;
    if (value)
      res += stringifyToken(value);
    return res;
  }
  exports.stringify = stringify;
});

// node_modules/yaml/dist/parse/cst-visit.js
var require_cst_visit = __commonJS(function(exports) {
  var BREAK = Symbol("break visit"), SKIP = Symbol("skip children"), REMOVE = Symbol("remove item");
  function visit(cst, visitor) {
    if ("type" in cst && cst.type === "document")
      cst = { start: cst.start, value: cst.value };
    _visit(Object.freeze([]), cst, visitor);
  }
  visit.BREAK = BREAK;
  visit.SKIP = SKIP;
  visit.REMOVE = REMOVE;
  visit.itemAtPath = (cst, path) => {
    let item = cst;
    for (let [field, index] of path) {
      let tok = item?.[field];
      if (tok && "items" in tok)
        item = tok.items[index];
      else
        return;
    }
    return item;
  };
  visit.parentCollection = (cst, path) => {
    let parent = visit.itemAtPath(cst, path.slice(0, -1)), field = path[path.length - 1][0], coll = parent?.[field];
    if (coll && "items" in coll)
      return coll;
    throw Error("Parent collection not found");
  };
  function _visit(path, item, visitor) {
    let ctrl = visitor(item, path);
    if (typeof ctrl === "symbol")
      return ctrl;
    for (let field of ["key", "value"]) {
      let token = item[field];
      if (token && "items" in token) {
        for (let i = 0;i < token.items.length; ++i) {
          let ci = _visit(Object.freeze(path.concat([[field, i]])), token.items[i], visitor);
          if (typeof ci === "number")
            i = ci - 1;
          else if (ci === BREAK)
            return BREAK;
          else if (ci === REMOVE)
            token.items.splice(i, 1), i -= 1;
        }
        if (typeof ctrl === "function" && field === "key")
          ctrl = ctrl(item, path);
      }
    }
    return typeof ctrl === "function" ? ctrl(item, path) : ctrl;
  }
  exports.visit = visit;
});

// node_modules/yaml/dist/parse/cst.js
var require_cst = __commonJS(function(exports) {
  var cstScalar = require_cst_scalar(), cstStringify = require_cst_stringify(), cstVisit = require_cst_visit(), BOM = "\uFEFF", DOCUMENT = "\x02", FLOW_END = "\x18", SCALAR = "\x1F", isCollection = (token) => !!token && ("items" in token), isScalar = (token) => !!token && (token.type === "scalar" || token.type === "single-quoted-scalar" || token.type === "double-quoted-scalar" || token.type === "block-scalar");
  function prettyToken(token) {
    switch (token) {
      case BOM:
        return "<BOM>";
      case DOCUMENT:
        return "<DOC>";
      case FLOW_END:
        return "<FLOW_END>";
      case SCALAR:
        return "<SCALAR>";
      default:
        return JSON.stringify(token);
    }
  }
  function tokenType(source) {
    switch (source) {
      case BOM:
        return "byte-order-mark";
      case DOCUMENT:
        return "doc-mode";
      case FLOW_END:
        return "flow-error-end";
      case SCALAR:
        return "scalar";
      case "---":
        return "doc-start";
      case "...":
        return "doc-end";
      case "":
      case `
`:
      case `\r
`:
        return "newline";
      case "-":
        return "seq-item-ind";
      case "?":
        return "explicit-key-ind";
      case ":":
        return "map-value-ind";
      case "{":
        return "flow-map-start";
      case "}":
        return "flow-map-end";
      case "[":
        return "flow-seq-start";
      case "]":
        return "flow-seq-end";
      case ",":
        return "comma";
    }
    switch (source[0]) {
      case " ":
      case "\t":
        return "space";
      case "#":
        return "comment";
      case "%":
        return "directive-line";
      case "*":
        return "alias";
      case "&":
        return "anchor";
      case "!":
        return "tag";
      case "'":
        return "single-quoted-scalar";
      case '"':
        return "double-quoted-scalar";
      case "|":
      case ">":
        return "block-scalar-header";
    }
    return null;
  }
  exports.createScalarToken = cstScalar.createScalarToken;
  exports.resolveAsScalar = cstScalar.resolveAsScalar;
  exports.setScalarValue = cstScalar.setScalarValue;
  exports.stringify = cstStringify.stringify;
  exports.visit = cstVisit.visit;
  exports.BOM = BOM;
  exports.DOCUMENT = DOCUMENT;
  exports.FLOW_END = FLOW_END;
  exports.SCALAR = SCALAR;
  exports.isCollection = isCollection;
  exports.isScalar = isScalar;
  exports.prettyToken = prettyToken;
  exports.tokenType = tokenType;
});

// node_modules/yaml/dist/parse/lexer.js
var require_lexer = __commonJS(function(exports) {
  var cst = require_cst();
  function isEmpty(ch) {
    switch (ch) {
      case void 0:
      case " ":
      case `
`:
      case "\r":
      case "\t":
        return !0;
      default:
        return !1;
    }
  }
  var hexDigits = new Set("0123456789ABCDEFabcdef"), tagChars = new Set("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-#;/?:@&=+$_.!~*'()"), flowIndicatorChars = new Set(",[]{}"), invalidAnchorChars = new Set(` ,[]{}
\r	`), isNotAnchorChar = (ch) => !ch || invalidAnchorChars.has(ch);

  class Lexer {
    constructor() {
      this.atEnd = !1, this.blockScalarIndent = -1, this.blockScalarKeep = !1, this.buffer = "", this.flowKey = !1, this.flowLevel = 0, this.indentNext = 0, this.indentValue = 0, this.lineEndPos = null, this.next = null, this.pos = 0;
    }
    *lex(source, incomplete = !1) {
      if (source) {
        if (typeof source !== "string")
          throw TypeError("source is not a string");
        this.buffer = this.buffer ? this.buffer + source : source, this.lineEndPos = null;
      }
      this.atEnd = !incomplete;
      let next = this.next ?? "stream";
      while (next && (incomplete || this.hasChars(1)))
        next = yield* this.parseNext(next);
    }
    atLineEnd() {
      let i = this.pos, ch = this.buffer[i];
      while (ch === " " || ch === "\t")
        ch = this.buffer[++i];
      if (!ch || ch === "#" || ch === `
`)
        return !0;
      if (ch === "\r")
        return this.buffer[i + 1] === `
`;
      return !1;
    }
    charAt(n) {
      return this.buffer[this.pos + n];
    }
    continueScalar(offset) {
      let ch = this.buffer[offset];
      if (this.indentNext > 0) {
        let indent = 0;
        while (ch === " ")
          ch = this.buffer[++indent + offset];
        if (ch === "\r") {
          let next = this.buffer[indent + offset + 1];
          if (next === `
` || !next && !this.atEnd)
            return offset + indent + 1;
        }
        return ch === `
` || indent >= this.indentNext || !ch && !this.atEnd ? offset + indent : -1;
      }
      if (ch === "-" || ch === ".") {
        let dt = this.buffer.substr(offset, 3);
        if ((dt === "---" || dt === "...") && isEmpty(this.buffer[offset + 3]))
          return -1;
      }
      return offset;
    }
    getLine() {
      let end = this.lineEndPos;
      if (typeof end !== "number" || end !== -1 && end < this.pos)
        end = this.buffer.indexOf(`
`, this.pos), this.lineEndPos = end;
      if (end === -1)
        return this.atEnd ? this.buffer.substring(this.pos) : null;
      if (this.buffer[end - 1] === "\r")
        end -= 1;
      return this.buffer.substring(this.pos, end);
    }
    hasChars(n) {
      return this.pos + n <= this.buffer.length;
    }
    setNext(state) {
      return this.buffer = this.buffer.substring(this.pos), this.pos = 0, this.lineEndPos = null, this.next = state, null;
    }
    peek(n) {
      return this.buffer.substr(this.pos, n);
    }
    *parseNext(next) {
      switch (next) {
        case "stream":
          return yield* this.parseStream();
        case "line-start":
          return yield* this.parseLineStart();
        case "block-start":
          return yield* this.parseBlockStart();
        case "doc":
          return yield* this.parseDocument();
        case "flow":
          return yield* this.parseFlowCollection();
        case "quoted-scalar":
          return yield* this.parseQuotedScalar();
        case "block-scalar":
          return yield* this.parseBlockScalar();
        case "plain-scalar":
          return yield* this.parsePlainScalar();
      }
    }
    *parseStream() {
      let line = this.getLine();
      if (line === null)
        return this.setNext("stream");
      if (line[0] === cst.BOM)
        yield* this.pushCount(1), line = line.substring(1);
      if (line[0] === "%") {
        let dirEnd = line.length, cs = line.indexOf("#");
        while (cs !== -1) {
          let ch = line[cs - 1];
          if (ch === " " || ch === "\t") {
            dirEnd = cs - 1;
            break;
          } else
            cs = line.indexOf("#", cs + 1);
        }
        while (!0) {
          let ch = line[dirEnd - 1];
          if (ch === " " || ch === "\t")
            dirEnd -= 1;
          else
            break;
        }
        let n = (yield* this.pushCount(dirEnd)) + (yield* this.pushSpaces(!0));
        return yield* this.pushCount(line.length - n), this.pushNewline(), "stream";
      }
      if (this.atLineEnd()) {
        let sp = yield* this.pushSpaces(!0);
        return yield* this.pushCount(line.length - sp), yield* this.pushNewline(), "stream";
      }
      return yield cst.DOCUMENT, yield* this.parseLineStart();
    }
    *parseLineStart() {
      let ch = this.charAt(0);
      if (!ch && !this.atEnd)
        return this.setNext("line-start");
      if (ch === "-" || ch === ".") {
        if (!this.atEnd && !this.hasChars(4))
          return this.setNext("line-start");
        let s = this.peek(3);
        if ((s === "---" || s === "...") && isEmpty(this.charAt(3)))
          return yield* this.pushCount(3), this.indentValue = 0, this.indentNext = 0, s === "---" ? "doc" : "stream";
      }
      if (this.indentValue = yield* this.pushSpaces(!1), this.indentNext > this.indentValue && !isEmpty(this.charAt(1)))
        this.indentNext = this.indentValue;
      return yield* this.parseBlockStart();
    }
    *parseBlockStart() {
      let [ch0, ch1] = this.peek(2);
      if (!ch1 && !this.atEnd)
        return this.setNext("block-start");
      if ((ch0 === "-" || ch0 === "?" || ch0 === ":") && isEmpty(ch1)) {
        let n = (yield* this.pushCount(1)) + (yield* this.pushSpaces(!0));
        return this.indentNext = this.indentValue + 1, this.indentValue += n, "block-start";
      }
      return "doc";
    }
    *parseDocument() {
      yield* this.pushSpaces(!0);
      let line = this.getLine();
      if (line === null)
        return this.setNext("doc");
      let n = yield* this.pushIndicators();
      switch (line[n]) {
        case "#":
          yield* this.pushCount(line.length - n);
        case void 0:
          return yield* this.pushNewline(), yield* this.parseLineStart();
        case "{":
        case "[":
          return yield* this.pushCount(1), this.flowKey = !1, this.flowLevel = 1, "flow";
        case "}":
        case "]":
          return yield* this.pushCount(1), "doc";
        case "*":
          return yield* this.pushUntil(isNotAnchorChar), "doc";
        case '"':
        case "'":
          return yield* this.parseQuotedScalar();
        case "|":
        case ">":
          return n += yield* this.parseBlockScalarHeader(), n += yield* this.pushSpaces(!0), yield* this.pushCount(line.length - n), yield* this.pushNewline(), yield* this.parseBlockScalar();
        default:
          return yield* this.parsePlainScalar();
      }
    }
    *parseFlowCollection() {
      let nl, sp, indent = -1;
      do {
        if (nl = yield* this.pushNewline(), nl > 0)
          sp = yield* this.pushSpaces(!1), this.indentValue = indent = sp;
        else
          sp = 0;
        sp += yield* this.pushSpaces(!0);
      } while (nl + sp > 0);
      let line = this.getLine();
      if (line === null)
        return this.setNext("flow");
      if (indent !== -1 && indent < this.indentNext && line[0] !== "#" || indent === 0 && (line.startsWith("---") || line.startsWith("...")) && isEmpty(line[3])) {
        if (!(indent === this.indentNext - 1 && this.flowLevel === 1 && (line[0] === "]" || line[0] === "}")))
          return this.flowLevel = 0, yield cst.FLOW_END, yield* this.parseLineStart();
      }
      let n = 0;
      while (line[n] === ",")
        n += yield* this.pushCount(1), n += yield* this.pushSpaces(!0), this.flowKey = !1;
      switch (n += yield* this.pushIndicators(), line[n]) {
        case void 0:
          return "flow";
        case "#":
          return yield* this.pushCount(line.length - n), "flow";
        case "{":
        case "[":
          return yield* this.pushCount(1), this.flowKey = !1, this.flowLevel += 1, "flow";
        case "}":
        case "]":
          return yield* this.pushCount(1), this.flowKey = !0, this.flowLevel -= 1, this.flowLevel ? "flow" : "doc";
        case "*":
          return yield* this.pushUntil(isNotAnchorChar), "flow";
        case '"':
        case "'":
          return this.flowKey = !0, yield* this.parseQuotedScalar();
        case ":": {
          let next = this.charAt(1);
          if (this.flowKey || isEmpty(next) || next === ",")
            return this.flowKey = !1, yield* this.pushCount(1), yield* this.pushSpaces(!0), "flow";
        }
        default:
          return this.flowKey = !1, yield* this.parsePlainScalar();
      }
    }
    *parseQuotedScalar() {
      let quote = this.charAt(0), end = this.buffer.indexOf(quote, this.pos + 1);
      if (quote === "'")
        while (end !== -1 && this.buffer[end + 1] === "'")
          end = this.buffer.indexOf("'", end + 2);
      else
        while (end !== -1) {
          let n = 0;
          while (this.buffer[end - 1 - n] === "\\")
            n += 1;
          if (n % 2 === 0)
            break;
          end = this.buffer.indexOf('"', end + 1);
        }
      let qb = this.buffer.substring(0, end), nl = qb.indexOf(`
`, this.pos);
      if (nl !== -1) {
        while (nl !== -1) {
          let cs = this.continueScalar(nl + 1);
          if (cs === -1)
            break;
          nl = qb.indexOf(`
`, cs);
        }
        if (nl !== -1)
          end = nl - (qb[nl - 1] === "\r" ? 2 : 1);
      }
      if (end === -1) {
        if (!this.atEnd)
          return this.setNext("quoted-scalar");
        end = this.buffer.length;
      }
      return yield* this.pushToIndex(end + 1, !1), this.flowLevel ? "flow" : "doc";
    }
    *parseBlockScalarHeader() {
      this.blockScalarIndent = -1, this.blockScalarKeep = !1;
      let i = this.pos;
      while (!0) {
        let ch = this.buffer[++i];
        if (ch === "+")
          this.blockScalarKeep = !0;
        else if (ch > "0" && ch <= "9")
          this.blockScalarIndent = Number(ch) - 1;
        else if (ch !== "-")
          break;
      }
      return yield* this.pushUntil((ch) => isEmpty(ch) || ch === "#");
    }
    *parseBlockScalar() {
      let nl = this.pos - 1, indent = 0, ch;
      loop:
        for (let i = this.pos;ch = this.buffer[i]; ++i)
          switch (ch) {
            case " ":
              indent += 1;
              break;
            case `
`:
              nl = i, indent = 0;
              break;
            case "\r": {
              let next = this.buffer[i + 1];
              if (!next && !this.atEnd)
                return this.setNext("block-scalar");
              if (next === `
`)
                break;
            }
            default:
              break loop;
          }
      if (!ch && !this.atEnd)
        return this.setNext("block-scalar");
      if (indent >= this.indentNext) {
        if (this.blockScalarIndent === -1)
          this.indentNext = indent;
        else
          this.indentNext = this.blockScalarIndent + (this.indentNext === 0 ? 1 : this.indentNext);
        do {
          let cs = this.continueScalar(nl + 1);
          if (cs === -1)
            break;
          nl = this.buffer.indexOf(`
`, cs);
        } while (nl !== -1);
        if (nl === -1) {
          if (!this.atEnd)
            return this.setNext("block-scalar");
          nl = this.buffer.length;
        }
      }
      let i = nl + 1;
      ch = this.buffer[i];
      while (ch === " ")
        ch = this.buffer[++i];
      if (ch === "\t") {
        while (ch === "\t" || ch === " " || ch === "\r" || ch === `
`)
          ch = this.buffer[++i];
        nl = i - 1;
      } else if (!this.blockScalarKeep)
        do {
          let i = nl - 1, ch = this.buffer[i];
          if (ch === "\r")
            ch = this.buffer[--i];
          let lastChar = i;
          while (ch === " ")
            ch = this.buffer[--i];
          if (ch === `
` && i >= this.pos && i + 1 + indent > lastChar)
            nl = i;
          else
            break;
        } while (!0);
      return yield cst.SCALAR, yield* this.pushToIndex(nl + 1, !0), yield* this.parseLineStart();
    }
    *parsePlainScalar() {
      let inFlow = this.flowLevel > 0, end = this.pos - 1, i = this.pos - 1, ch;
      while (ch = this.buffer[++i])
        if (ch === ":") {
          let next = this.buffer[i + 1];
          if (isEmpty(next) || inFlow && flowIndicatorChars.has(next))
            break;
          end = i;
        } else if (isEmpty(ch)) {
          let next = this.buffer[i + 1];
          if (ch === "\r")
            if (next === `
`)
              i += 1, ch = `
`, next = this.buffer[i + 1];
            else
              end = i;
          if (next === "#" || inFlow && flowIndicatorChars.has(next))
            break;
          if (ch === `
`) {
            let cs = this.continueScalar(i + 1);
            if (cs === -1)
              break;
            i = Math.max(i, cs - 2);
          }
        } else {
          if (inFlow && flowIndicatorChars.has(ch))
            break;
          end = i;
        }
      if (!ch && !this.atEnd)
        return this.setNext("plain-scalar");
      return yield cst.SCALAR, yield* this.pushToIndex(end + 1, !0), inFlow ? "flow" : "doc";
    }
    *pushCount(n) {
      if (n > 0)
        return yield this.buffer.substr(this.pos, n), this.pos += n, n;
      return 0;
    }
    *pushToIndex(i, allowEmpty) {
      let s = this.buffer.slice(this.pos, i);
      if (s)
        return yield s, this.pos += s.length, s.length;
      else if (allowEmpty)
        yield "";
      return 0;
    }
    *pushIndicators() {
      let n = 0;
      loop:
        while (!0) {
          switch (this.charAt(0)) {
            case "!":
              n += yield* this.pushTag(), n += yield* this.pushSpaces(!0);
              continue loop;
            case "&":
              n += yield* this.pushUntil(isNotAnchorChar), n += yield* this.pushSpaces(!0);
              continue loop;
            case "-":
            case "?":
            case ":": {
              let inFlow = this.flowLevel > 0, ch1 = this.charAt(1);
              if (isEmpty(ch1) || inFlow && flowIndicatorChars.has(ch1)) {
                if (!inFlow)
                  this.indentNext = this.indentValue + 1;
                else if (this.flowKey)
                  this.flowKey = !1;
                n += yield* this.pushCount(1), n += yield* this.pushSpaces(!0);
                continue loop;
              }
            }
          }
          break loop;
        }
      return n;
    }
    *pushTag() {
      if (this.charAt(1) === "<") {
        let i = this.pos + 2, ch = this.buffer[i];
        while (!isEmpty(ch) && ch !== ">")
          ch = this.buffer[++i];
        return yield* this.pushToIndex(ch === ">" ? i + 1 : i, !1);
      } else {
        let i = this.pos + 1, ch = this.buffer[i];
        while (ch)
          if (tagChars.has(ch))
            ch = this.buffer[++i];
          else if (ch === "%" && hexDigits.has(this.buffer[i + 1]) && hexDigits.has(this.buffer[i + 2]))
            ch = this.buffer[i += 3];
          else
            break;
        return yield* this.pushToIndex(i, !1);
      }
    }
    *pushNewline() {
      let ch = this.buffer[this.pos];
      if (ch === `
`)
        return yield* this.pushCount(1);
      else if (ch === "\r" && this.charAt(1) === `
`)
        return yield* this.pushCount(2);
      else
        return 0;
    }
    *pushSpaces(allowTabs) {
      let i = this.pos - 1, ch;
      do
        ch = this.buffer[++i];
      while (ch === " " || allowTabs && ch === "\t");
      let n = i - this.pos;
      if (n > 0)
        yield this.buffer.substr(this.pos, n), this.pos = i;
      return n;
    }
    *pushUntil(test) {
      let i = this.pos, ch = this.buffer[i];
      while (!test(ch))
        ch = this.buffer[++i];
      return yield* this.pushToIndex(i, !1);
    }
  }
  exports.Lexer = Lexer;
});

// node_modules/yaml/dist/parse/line-counter.js
var require_line_counter = __commonJS(function(exports) {
  class LineCounter {
    constructor() {
      this.lineStarts = [], this.addNewLine = (offset) => this.lineStarts.push(offset), this.linePos = (offset) => {
        let low = 0, high = this.lineStarts.length;
        while (low < high) {
          let mid = low + high >> 1;
          if (this.lineStarts[mid] < offset)
            low = mid + 1;
          else
            high = mid;
        }
        if (this.lineStarts[low] === offset)
          return { line: low + 1, col: 1 };
        if (low === 0)
          return { line: 0, col: offset };
        let start = this.lineStarts[low - 1];
        return { line: low, col: offset - start + 1 };
      };
    }
  }
  exports.LineCounter = LineCounter;
});

// node_modules/yaml/dist/parse/parser.js
var require_parser = __commonJS(function(exports) {
  var node_process = __require("process"), cst = require_cst(), lexer = require_lexer();
  function includesToken(list, type) {
    for (let i = 0;i < list.length; ++i)
      if (list[i].type === type)
        return !0;
    return !1;
  }
  function findNonEmptyIndex(list) {
    for (let i = 0;i < list.length; ++i)
      switch (list[i].type) {
        case "space":
        case "comment":
        case "newline":
          break;
        default:
          return i;
      }
    return -1;
  }
  function isFlowToken(token) {
    switch (token?.type) {
      case "alias":
      case "scalar":
      case "single-quoted-scalar":
      case "double-quoted-scalar":
      case "flow-collection":
        return !0;
      default:
        return !1;
    }
  }
  function getPrevProps(parent) {
    switch (parent.type) {
      case "document":
        return parent.start;
      case "block-map": {
        let it = parent.items[parent.items.length - 1];
        return it.sep ?? it.start;
      }
      case "block-seq":
        return parent.items[parent.items.length - 1].start;
      default:
        return [];
    }
  }
  function getFirstKeyStartProps(prev) {
    if (prev.length === 0)
      return [];
    let i = prev.length;
    loop:
      while (--i >= 0)
        switch (prev[i].type) {
          case "doc-start":
          case "explicit-key-ind":
          case "map-value-ind":
          case "seq-item-ind":
          case "newline":
            break loop;
        }
    while (prev[++i]?.type === "space")
      ;
    return prev.splice(i, prev.length);
  }
  function arrayPushArray(target, source) {
    if (source.length < 1e5)
      Array.prototype.push.apply(target, source);
    else
      for (let i = 0;i < source.length; ++i)
        target.push(source[i]);
  }
  function fixFlowSeqItems(fc) {
    if (fc.start.type === "flow-seq-start") {
      for (let it of fc.items)
        if (it.sep && !it.value && !includesToken(it.start, "explicit-key-ind") && !includesToken(it.sep, "map-value-ind")) {
          if (it.key)
            it.value = it.key;
          if (delete it.key, isFlowToken(it.value))
            if (it.value.end)
              arrayPushArray(it.value.end, it.sep);
            else
              it.value.end = it.sep;
          else
            arrayPushArray(it.start, it.sep);
          delete it.sep;
        }
    }
  }

  class Parser {
    constructor(onNewLine) {
      this.atNewLine = !0, this.atScalar = !1, this.indent = 0, this.offset = 0, this.onKeyLine = !1, this.stack = [], this.source = "", this.type = "", this.lexer = new lexer.Lexer, this.onNewLine = onNewLine;
    }
    *parse(source, incomplete = !1) {
      if (this.onNewLine && this.offset === 0)
        this.onNewLine(0);
      for (let lexeme of this.lexer.lex(source, incomplete))
        yield* this.next(lexeme);
      if (!incomplete)
        yield* this.end();
    }
    *next(source) {
      if (this.source = source, node_process.env.LOG_TOKENS)
        console.log("|", cst.prettyToken(source));
      if (this.atScalar) {
        this.atScalar = !1, yield* this.step(), this.offset += source.length;
        return;
      }
      let type = cst.tokenType(source);
      if (!type) {
        let message = `Not a YAML token: ${source}`;
        yield* this.pop({ type: "error", offset: this.offset, message, source }), this.offset += source.length;
      } else if (type === "scalar")
        this.atNewLine = !1, this.atScalar = !0, this.type = "scalar";
      else {
        switch (this.type = type, yield* this.step(), type) {
          case "newline":
            if (this.atNewLine = !0, this.indent = 0, this.onNewLine)
              this.onNewLine(this.offset + source.length);
            break;
          case "space":
            if (this.atNewLine && source[0] === " ")
              this.indent += source.length;
            break;
          case "explicit-key-ind":
          case "map-value-ind":
          case "seq-item-ind":
            if (this.atNewLine)
              this.indent += source.length;
            break;
          case "doc-mode":
          case "flow-error-end":
            return;
          default:
            this.atNewLine = !1;
        }
        this.offset += source.length;
      }
    }
    *end() {
      while (this.stack.length > 0)
        yield* this.pop();
    }
    get sourceToken() {
      return {
        type: this.type,
        offset: this.offset,
        indent: this.indent,
        source: this.source
      };
    }
    *step() {
      let top = this.peek(1);
      if (this.type === "doc-end" && top?.type !== "doc-end") {
        while (this.stack.length > 0)
          yield* this.pop();
        this.stack.push({
          type: "doc-end",
          offset: this.offset,
          source: this.source
        });
        return;
      }
      if (!top)
        return yield* this.stream();
      switch (top.type) {
        case "document":
          return yield* this.document(top);
        case "alias":
        case "scalar":
        case "single-quoted-scalar":
        case "double-quoted-scalar":
          return yield* this.scalar(top);
        case "block-scalar":
          return yield* this.blockScalar(top);
        case "block-map":
          return yield* this.blockMap(top);
        case "block-seq":
          return yield* this.blockSequence(top);
        case "flow-collection":
          return yield* this.flowCollection(top);
        case "doc-end":
          return yield* this.documentEnd(top);
      }
      yield* this.pop();
    }
    peek(n) {
      return this.stack[this.stack.length - n];
    }
    *pop(error) {
      let token = error ?? this.stack.pop();
      if (!token)
        yield { type: "error", offset: this.offset, source: "", message: "Tried to pop an empty stack" };
      else if (this.stack.length === 0)
        yield token;
      else {
        let top = this.peek(1);
        if (token.type === "block-scalar")
          token.indent = "indent" in top ? top.indent : 0;
        else if (token.type === "flow-collection" && top.type === "document")
          token.indent = 0;
        if (token.type === "flow-collection")
          fixFlowSeqItems(token);
        switch (top.type) {
          case "document":
            top.value = token;
            break;
          case "block-scalar":
            top.props.push(token);
            break;
          case "block-map": {
            let it = top.items[top.items.length - 1];
            if (it.value) {
              top.items.push({ start: [], key: token, sep: [] }), this.onKeyLine = !0;
              return;
            } else if (it.sep)
              it.value = token;
            else {
              Object.assign(it, { key: token, sep: [] }), this.onKeyLine = !it.explicitKey;
              return;
            }
            break;
          }
          case "block-seq": {
            let it = top.items[top.items.length - 1];
            if (it.value)
              top.items.push({ start: [], value: token });
            else
              it.value = token;
            break;
          }
          case "flow-collection": {
            let it = top.items[top.items.length - 1];
            if (!it || it.value)
              top.items.push({ start: [], key: token, sep: [] });
            else if (it.sep)
              it.value = token;
            else
              Object.assign(it, { key: token, sep: [] });
            return;
          }
          default:
            yield* this.pop(), yield* this.pop(token);
        }
        if ((top.type === "document" || top.type === "block-map" || top.type === "block-seq") && (token.type === "block-map" || token.type === "block-seq")) {
          let last = token.items[token.items.length - 1];
          if (last && !last.sep && !last.value && last.start.length > 0 && findNonEmptyIndex(last.start) === -1 && (token.indent === 0 || last.start.every((st) => st.type !== "comment" || st.indent < token.indent))) {
            if (top.type === "document")
              top.end = last.start;
            else
              top.items.push({ start: last.start });
            token.items.splice(-1, 1);
          }
        }
      }
    }
    *stream() {
      switch (this.type) {
        case "directive-line":
          yield { type: "directive", offset: this.offset, source: this.source };
          return;
        case "byte-order-mark":
        case "space":
        case "comment":
        case "newline":
          yield this.sourceToken;
          return;
        case "doc-mode":
        case "doc-start": {
          let doc = {
            type: "document",
            offset: this.offset,
            start: []
          };
          if (this.type === "doc-start")
            doc.start.push(this.sourceToken);
          this.stack.push(doc);
          return;
        }
      }
      yield {
        type: "error",
        offset: this.offset,
        message: `Unexpected ${this.type} token in YAML stream`,
        source: this.source
      };
    }
    *document(doc) {
      if (doc.value)
        return yield* this.lineEnd(doc);
      switch (this.type) {
        case "doc-start": {
          if (findNonEmptyIndex(doc.start) !== -1)
            yield* this.pop(), yield* this.step();
          else
            doc.start.push(this.sourceToken);
          return;
        }
        case "anchor":
        case "tag":
        case "space":
        case "comment":
        case "newline":
          doc.start.push(this.sourceToken);
          return;
      }
      let bv = this.startBlockValue(doc);
      if (bv)
        this.stack.push(bv);
      else
        yield {
          type: "error",
          offset: this.offset,
          message: `Unexpected ${this.type} token in YAML document`,
          source: this.source
        };
    }
    *scalar(scalar) {
      if (this.type === "map-value-ind") {
        let prev = getPrevProps(this.peek(2)), start = getFirstKeyStartProps(prev), sep;
        if (scalar.end)
          sep = scalar.end, sep.push(this.sourceToken), delete scalar.end;
        else
          sep = [this.sourceToken];
        let map = {
          type: "block-map",
          offset: scalar.offset,
          indent: scalar.indent,
          items: [{ start, key: scalar, sep }]
        };
        this.onKeyLine = !0, this.stack[this.stack.length - 1] = map;
      } else
        yield* this.lineEnd(scalar);
    }
    *blockScalar(scalar) {
      switch (this.type) {
        case "space":
        case "comment":
        case "newline":
          scalar.props.push(this.sourceToken);
          return;
        case "scalar":
          if (scalar.source = this.source, this.atNewLine = !0, this.indent = 0, this.onNewLine) {
            let nl = this.source.indexOf(`
`) + 1;
            while (nl !== 0)
              this.onNewLine(this.offset + nl), nl = this.source.indexOf(`
`, nl) + 1;
          }
          yield* this.pop();
          break;
        default:
          yield* this.pop(), yield* this.step();
      }
    }
    *blockMap(map) {
      let it = map.items[map.items.length - 1];
      switch (this.type) {
        case "newline":
          if (this.onKeyLine = !1, it.value) {
            let end = "end" in it.value ? it.value.end : void 0;
            if ((Array.isArray(end) ? end[end.length - 1] : void 0)?.type === "comment")
              end?.push(this.sourceToken);
            else
              map.items.push({ start: [this.sourceToken] });
          } else if (it.sep)
            it.sep.push(this.sourceToken);
          else
            it.start.push(this.sourceToken);
          return;
        case "space":
        case "comment":
          if (it.value)
            map.items.push({ start: [this.sourceToken] });
          else if (it.sep)
            it.sep.push(this.sourceToken);
          else {
            if (this.atIndentedComment(it.start, map.indent)) {
              let end = map.items[map.items.length - 2]?.value?.end;
              if (Array.isArray(end)) {
                arrayPushArray(end, it.start), end.push(this.sourceToken), map.items.pop();
                return;
              }
            }
            it.start.push(this.sourceToken);
          }
          return;
      }
      if (this.indent >= map.indent) {
        let atMapIndent = !this.onKeyLine && this.indent === map.indent, atNextItem = atMapIndent && (it.sep || it.explicitKey) && this.type !== "seq-item-ind", start = [];
        if (atNextItem && it.sep && !it.value) {
          let nl = [];
          for (let i = 0;i < it.sep.length; ++i) {
            let st = it.sep[i];
            switch (st.type) {
              case "newline":
                nl.push(i);
                break;
              case "space":
                break;
              case "comment":
                if (st.indent > map.indent)
                  nl.length = 0;
                break;
              default:
                nl.length = 0;
            }
          }
          if (nl.length >= 2)
            start = it.sep.splice(nl[1]);
        }
        switch (this.type) {
          case "anchor":
          case "tag":
            if (atNextItem || it.value)
              start.push(this.sourceToken), map.items.push({ start }), this.onKeyLine = !0;
            else if (it.sep)
              it.sep.push(this.sourceToken);
            else
              it.start.push(this.sourceToken);
            return;
          case "explicit-key-ind":
            if (!it.sep && !it.explicitKey)
              it.start.push(this.sourceToken), it.explicitKey = !0;
            else if (atNextItem || it.value)
              start.push(this.sourceToken), map.items.push({ start, explicitKey: !0 });
            else
              this.stack.push({
                type: "block-map",
                offset: this.offset,
                indent: this.indent,
                items: [{ start: [this.sourceToken], explicitKey: !0 }]
              });
            this.onKeyLine = !0;
            return;
          case "map-value-ind":
            if (it.explicitKey)
              if (!it.sep)
                if (includesToken(it.start, "newline"))
                  Object.assign(it, { key: null, sep: [this.sourceToken] });
                else {
                  let start = getFirstKeyStartProps(it.start);
                  this.stack.push({
                    type: "block-map",
                    offset: this.offset,
                    indent: this.indent,
                    items: [{ start, key: null, sep: [this.sourceToken] }]
                  });
                }
              else if (it.value)
                map.items.push({ start: [], key: null, sep: [this.sourceToken] });
              else if (includesToken(it.sep, "map-value-ind"))
                this.stack.push({
                  type: "block-map",
                  offset: this.offset,
                  indent: this.indent,
                  items: [{ start, key: null, sep: [this.sourceToken] }]
                });
              else if (isFlowToken(it.key) && !includesToken(it.sep, "newline")) {
                let start = getFirstKeyStartProps(it.start), { key, sep } = it;
                sep.push(this.sourceToken), delete it.key, delete it.sep, this.stack.push({
                  type: "block-map",
                  offset: this.offset,
                  indent: this.indent,
                  items: [{ start, key, sep }]
                });
              } else if (start.length > 0)
                it.sep = it.sep.concat(start, this.sourceToken);
              else
                it.sep.push(this.sourceToken);
            else if (!it.sep)
              Object.assign(it, { key: null, sep: [this.sourceToken] });
            else if (it.value || atNextItem)
              map.items.push({ start, key: null, sep: [this.sourceToken] });
            else if (includesToken(it.sep, "map-value-ind"))
              this.stack.push({
                type: "block-map",
                offset: this.offset,
                indent: this.indent,
                items: [{ start: [], key: null, sep: [this.sourceToken] }]
              });
            else
              it.sep.push(this.sourceToken);
            this.onKeyLine = !0;
            return;
          case "alias":
          case "scalar":
          case "single-quoted-scalar":
          case "double-quoted-scalar": {
            let fs = this.flowScalar(this.type);
            if (atNextItem || it.value)
              map.items.push({ start, key: fs, sep: [] }), this.onKeyLine = !0;
            else if (it.sep)
              this.stack.push(fs);
            else
              Object.assign(it, { key: fs, sep: [] }), this.onKeyLine = !0;
            return;
          }
          default: {
            let bv = this.startBlockValue(map);
            if (bv) {
              if (bv.type === "block-seq") {
                if (!it.explicitKey && it.sep && !includesToken(it.sep, "newline")) {
                  yield* this.pop({
                    type: "error",
                    offset: this.offset,
                    message: "Unexpected block-seq-ind on same line with key",
                    source: this.source
                  });
                  return;
                }
              } else if (atMapIndent)
                map.items.push({ start });
              this.stack.push(bv);
              return;
            }
          }
        }
      }
      yield* this.pop(), yield* this.step();
    }
    *blockSequence(seq) {
      let it = seq.items[seq.items.length - 1];
      switch (this.type) {
        case "newline":
          if (it.value) {
            let end = "end" in it.value ? it.value.end : void 0;
            if ((Array.isArray(end) ? end[end.length - 1] : void 0)?.type === "comment")
              end?.push(this.sourceToken);
            else
              seq.items.push({ start: [this.sourceToken] });
          } else
            it.start.push(this.sourceToken);
          return;
        case "space":
        case "comment":
          if (it.value)
            seq.items.push({ start: [this.sourceToken] });
          else {
            if (this.atIndentedComment(it.start, seq.indent)) {
              let end = seq.items[seq.items.length - 2]?.value?.end;
              if (Array.isArray(end)) {
                arrayPushArray(end, it.start), end.push(this.sourceToken), seq.items.pop();
                return;
              }
            }
            it.start.push(this.sourceToken);
          }
          return;
        case "anchor":
        case "tag":
          if (it.value || this.indent <= seq.indent)
            break;
          it.start.push(this.sourceToken);
          return;
        case "seq-item-ind":
          if (this.indent !== seq.indent)
            break;
          if (it.value || includesToken(it.start, "seq-item-ind"))
            seq.items.push({ start: [this.sourceToken] });
          else
            it.start.push(this.sourceToken);
          return;
      }
      if (this.indent > seq.indent) {
        let bv = this.startBlockValue(seq);
        if (bv) {
          this.stack.push(bv);
          return;
        }
      }
      yield* this.pop(), yield* this.step();
    }
    *flowCollection(fc) {
      let it = fc.items[fc.items.length - 1];
      if (this.type === "flow-error-end") {
        let top;
        do
          yield* this.pop(), top = this.peek(1);
        while (top?.type === "flow-collection");
      } else if (fc.end.length === 0) {
        switch (this.type) {
          case "comma":
          case "explicit-key-ind":
            if (!it || it.sep)
              fc.items.push({ start: [this.sourceToken] });
            else
              it.start.push(this.sourceToken);
            return;
          case "map-value-ind":
            if (!it || it.value)
              fc.items.push({ start: [], key: null, sep: [this.sourceToken] });
            else if (it.sep)
              it.sep.push(this.sourceToken);
            else
              Object.assign(it, { key: null, sep: [this.sourceToken] });
            return;
          case "space":
          case "comment":
          case "newline":
          case "anchor":
          case "tag":
            if (!it || it.value)
              fc.items.push({ start: [this.sourceToken] });
            else if (it.sep)
              it.sep.push(this.sourceToken);
            else
              it.start.push(this.sourceToken);
            return;
          case "alias":
          case "scalar":
          case "single-quoted-scalar":
          case "double-quoted-scalar": {
            let fs = this.flowScalar(this.type);
            if (!it || it.value)
              fc.items.push({ start: [], key: fs, sep: [] });
            else if (it.sep)
              this.stack.push(fs);
            else
              Object.assign(it, { key: fs, sep: [] });
            return;
          }
          case "flow-map-end":
          case "flow-seq-end":
            fc.end.push(this.sourceToken);
            return;
        }
        let bv = this.startBlockValue(fc);
        if (bv)
          this.stack.push(bv);
        else
          yield* this.pop(), yield* this.step();
      } else {
        let parent = this.peek(2);
        if (parent.type === "block-map" && (this.type === "map-value-ind" && parent.indent === fc.indent || this.type === "newline" && !parent.items[parent.items.length - 1].sep))
          yield* this.pop(), yield* this.step();
        else if (this.type === "map-value-ind" && parent.type !== "flow-collection") {
          let prev = getPrevProps(parent), start = getFirstKeyStartProps(prev);
          fixFlowSeqItems(fc);
          let sep = fc.end.splice(1, fc.end.length);
          sep.push(this.sourceToken);
          let map = {
            type: "block-map",
            offset: fc.offset,
            indent: fc.indent,
            items: [{ start, key: fc, sep }]
          };
          this.onKeyLine = !0, this.stack[this.stack.length - 1] = map;
        } else
          yield* this.lineEnd(fc);
      }
    }
    flowScalar(type) {
      if (this.onNewLine) {
        let nl = this.source.indexOf(`
`) + 1;
        while (nl !== 0)
          this.onNewLine(this.offset + nl), nl = this.source.indexOf(`
`, nl) + 1;
      }
      return {
        type,
        offset: this.offset,
        indent: this.indent,
        source: this.source
      };
    }
    startBlockValue(parent) {
      switch (this.type) {
        case "alias":
        case "scalar":
        case "single-quoted-scalar":
        case "double-quoted-scalar":
          return this.flowScalar(this.type);
        case "block-scalar-header":
          return {
            type: "block-scalar",
            offset: this.offset,
            indent: this.indent,
            props: [this.sourceToken],
            source: ""
          };
        case "flow-map-start":
        case "flow-seq-start":
          return {
            type: "flow-collection",
            offset: this.offset,
            indent: this.indent,
            start: this.sourceToken,
            items: [],
            end: []
          };
        case "seq-item-ind":
          return {
            type: "block-seq",
            offset: this.offset,
            indent: this.indent,
            items: [{ start: [this.sourceToken] }]
          };
        case "explicit-key-ind": {
          this.onKeyLine = !0;
          let prev = getPrevProps(parent), start = getFirstKeyStartProps(prev);
          return start.push(this.sourceToken), {
            type: "block-map",
            offset: this.offset,
            indent: this.indent,
            items: [{ start, explicitKey: !0 }]
          };
        }
        case "map-value-ind": {
          this.onKeyLine = !0;
          let prev = getPrevProps(parent), start = getFirstKeyStartProps(prev);
          return {
            type: "block-map",
            offset: this.offset,
            indent: this.indent,
            items: [{ start, key: null, sep: [this.sourceToken] }]
          };
        }
      }
      return null;
    }
    atIndentedComment(start, indent) {
      if (this.type !== "comment")
        return !1;
      if (this.indent <= indent)
        return !1;
      return start.every((st) => st.type === "newline" || st.type === "space");
    }
    *documentEnd(docEnd) {
      if (this.type !== "doc-mode") {
        if (docEnd.end)
          docEnd.end.push(this.sourceToken);
        else
          docEnd.end = [this.sourceToken];
        if (this.type === "newline")
          yield* this.pop();
      }
    }
    *lineEnd(token) {
      switch (this.type) {
        case "comma":
        case "doc-start":
        case "doc-end":
        case "flow-seq-end":
        case "flow-map-end":
        case "map-value-ind":
          yield* this.pop(), yield* this.step();
          break;
        case "newline":
          this.onKeyLine = !1;
        case "space":
        case "comment":
        default:
          if (token.end)
            token.end.push(this.sourceToken);
          else
            token.end = [this.sourceToken];
          if (this.type === "newline")
            yield* this.pop();
      }
    }
  }
  exports.Parser = Parser;
});

// node_modules/yaml/dist/public-api.js
var require_public_api = __commonJS(function(exports) {
  var composer = require_composer(), Document = require_Document(), errors = require_errors(), log = require_log(), identity = require_identity(), lineCounter = require_line_counter(), parser = require_parser();
  function parseOptions(options) {
    let prettyErrors = options.prettyErrors !== !1;
    return { lineCounter: options.lineCounter || prettyErrors && new lineCounter.LineCounter || null, prettyErrors };
  }
  function parseAllDocuments(source, options = {}) {
    let { lineCounter, prettyErrors } = parseOptions(options), parser$1 = new parser.Parser(lineCounter?.addNewLine), composer$1 = new composer.Composer(options), docs = Array.from(composer$1.compose(parser$1.parse(source)));
    if (prettyErrors && lineCounter)
      for (let doc of docs)
        doc.errors.forEach(errors.prettifyError(source, lineCounter)), doc.warnings.forEach(errors.prettifyError(source, lineCounter));
    if (docs.length > 0)
      return docs;
    return Object.assign([], { empty: !0 }, composer$1.streamInfo());
  }
  function parseDocument(source, options = {}) {
    let { lineCounter, prettyErrors } = parseOptions(options), parser$1 = new parser.Parser(lineCounter?.addNewLine), composer$1 = new composer.Composer(options), doc = null;
    for (let _doc of composer$1.compose(parser$1.parse(source), !0, source.length))
      if (!doc)
        doc = _doc;
      else if (doc.options.logLevel !== "silent") {
        doc.errors.push(new errors.YAMLParseError(_doc.range.slice(0, 2), "MULTIPLE_DOCS", "Source contains multiple documents; please use YAML.parseAllDocuments()"));
        break;
      }
    if (prettyErrors && lineCounter)
      doc.errors.forEach(errors.prettifyError(source, lineCounter)), doc.warnings.forEach(errors.prettifyError(source, lineCounter));
    return doc;
  }
  function parse(src, reviver, options) {
    let _reviver = void 0;
    if (typeof reviver === "function")
      _reviver = reviver;
    else if (options === void 0 && reviver && typeof reviver === "object")
      options = reviver;
    let doc = parseDocument(src, options);
    if (!doc)
      return null;
    if (doc.warnings.forEach((warning) => log.warn(doc.options.logLevel, warning)), doc.errors.length > 0)
      if (doc.options.logLevel !== "silent")
        throw doc.errors[0];
      else
        doc.errors = [];
    return doc.toJS(Object.assign({ reviver: _reviver }, options));
  }
  function stringify(value, replacer, options) {
    let _replacer = null;
    if (typeof replacer === "function" || Array.isArray(replacer))
      _replacer = replacer;
    else if (options === void 0 && replacer)
      options = replacer;
    if (typeof options === "string")
      options = options.length;
    if (typeof options === "number") {
      let indent = Math.round(options);
      options = indent < 1 ? void 0 : indent > 8 ? { indent: 8 } : { indent };
    }
    if (value === void 0) {
      let { keepUndefined } = options ?? replacer ?? {};
      if (!keepUndefined)
        return;
    }
    if (identity.isDocument(value) && !_replacer)
      return value.toString(options);
    return new Document.Document(value, _replacer, options).toString(options);
  }
  exports.parse = parse;
  exports.parseAllDocuments = parseAllDocuments;
  exports.parseDocument = parseDocument;
  exports.stringify = stringify;
});

// action/src/main.ts
import { appendFile, readFile as readFile3, writeFile as writeFile3 } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path9 from "node:path";
import { fileURLToPath } from "node:url";

// src/cli.ts
import { randomBytes as randomBytes2 } from "node:crypto";
import { readFile as readFile2, rename as rename2, rm as rm2, stat as stat3, writeFile as writeFile2 } from "node:fs/promises";
import * as path8 from "node:path";

// src/core/engine.ts
import * as path5 from "node:path";

// src/lockfiles/types.ts
class LockfileError extends Error {
  name = "LockfileError";
}

class NoLockfileError extends LockfileError {
  name = "NoLockfileError";
}

// src/util/lines.ts
function quoteClip(s, max = 80) {
  let clipped = s.length > max ? `${s.slice(0, max)}…` : s;
  return JSON.stringify(clipped);
}
function objectKeyLines(content, opener = "{") {
  let out = /* @__PURE__ */ new Map, n = content.length, blank = (i) => {
    while (i < n && (content[i] === " " || content[i] === "\t"))
      i++;
    return i;
  }, line = 1, i = 0;
  while (i < n) {
    let eol = content.indexOf(`
`, i);
    if (eol < 0)
      eol = n;
    let j = blank(i);
    if (content[j] === '"') {
      let start = j;
      j++;
      while (j < eol && content[j] !== '"')
        j += content[j] === "\\" ? 2 : 1;
      if (j < eol) {
        let lit = content.slice(start, j + 1);
        if (j = blank(j + 1), content[j] === ":") {
          if (j = blank(j + 1), content[j] === opener)
            try {
              let k = JSON.parse(lit);
              if (typeof k === "string" && !out.has(k))
                out.set(k, line);
            } catch {}
        }
      }
    }
    i = eol + 1, line++;
  }
  return out;
}
function yamlSectionKeyLines(content, section) {
  let out = /* @__PURE__ */ new Map, n = content.length, head = `${section}:`, inSection = !1, keyIndent = -1, line = 0, i = 0;
  while (i < n) {
    let eol = content.indexOf(`
`, i);
    if (eol < 0)
      eol = n;
    line++;
    let c = content[i];
    if (c !== " " && c !== "\t" && c !== `
` && c !== "\r" && c !== "#" && i < eol)
      inSection = content.startsWith(head, i) && (i + head.length >= eol || " \t\r".includes(content[i + head.length])), keyIndent = -1;
    else if (inSection) {
      let j = i;
      while (j < eol && content[j] === " ")
        j++;
      let ch = content[j];
      if (j < eol && ch !== "#" && ch !== "\r" && ch !== "\t" && (keyIndent < 0 || j - i === keyIndent)) {
        if (keyIndent < 0)
          keyIndent = j - i;
        let key = readYamlKey(content, j, eol);
        if (key !== void 0 && !out.has(key))
          out.set(key, line);
      }
    }
    i = eol + 1;
  }
  return out;
}
function readYamlKey(s, start, eol) {
  let q = s[start], end = eol;
  while (end > start && (s[end - 1] === "\r" || s[end - 1] === " " || s[end - 1] === "\t"))
    end--;
  if (q === "'" || q === '"') {
    let j = start + 1;
    while (j < end)
      if (q === "'") {
        if (s[j] === "'") {
          if (s[j + 1] === "'") {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      } else {
        if (s[j] === '"')
          break;
        j += s[j] === "\\" ? 2 : 1;
      }
    if (j >= end)
      return;
    let k = j + 1;
    while (k < end && (s[k] === " " || s[k] === "\t"))
      k++;
    if (s[k] !== ":" || k + 1 < end && s[k + 1] !== " " && s[k + 1] !== "\t")
      return;
    let lit = s.slice(start + 1, j);
    if (q === "'")
      return lit.replaceAll("''", "'");
    try {
      let v = JSON.parse(`"${lit}"`);
      return typeof v === "string" ? v : void 0;
    } catch {
      return;
    }
  }
  if (q === "-" || q === "?" || q === "[" || q === "{" || q === "&" || q === "*" || q === "!" || q === "|" || q === ">")
    return;
  for (let j = start;j < end; j++)
    if (s[j] === ":" && (j + 1 >= end || s[j + 1] === " " || s[j + 1] === "\t"))
      return s.slice(start, j);
  return;
}
function yamlTopKeyLines(content) {
  let out = /* @__PURE__ */ new Map, n = content.length, line = 0, i = content.charCodeAt(0) === 65279 ? 1 : 0;
  while (i < n) {
    let eol = content.indexOf(`
`, i);
    if (eol < 0)
      eol = n;
    line++;
    let c = content[i];
    if (i < eol && c !== " " && c !== "\t" && c !== "#" && c !== "\r") {
      let key = readYamlKey(content, i, eol);
      if (key !== void 0 && !out.has(key))
        out.set(key, line);
    }
    i = eol + 1;
  }
  return out;
}

// src/util/jsonc.ts
var MAX_DEPTH = 64, NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y, HEX4 = /^[0-9a-fA-F]{4}$/, SIMPLE_ESCAPES = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: `
`, r: "\r", t: "\t" };
function parseJsonc(text, opts = {}) {
  let n = text.length, json = opts.json === !0, i = text.charCodeAt(0) === 65279 ? 1 : 0, fail = (what, at = i) => {
    let line = 1, col = 1;
    for (let k = 0;k < at && k < n; k++) {
      let c = text.charCodeAt(k);
      if (c === 10 || c === 13 && text.charCodeAt(k + 1) !== 10)
        line++, col = 1;
      else if (c !== 13)
        col++;
    }
    return new LockfileError(`${what} at line ${line} column ${col}`);
  }, bad = text.indexOf("�");
  if (bad >= 0)
    throw fail("U+FFFD (invalid UTF-8) is not allowed", bad);
  if (json && i === 1)
    throw fail("a byte order mark is not allowed", 0);
  let skip = () => {
    while (i < n) {
      let c = text.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13)
        i++;
      else if (json && c === 47 && (text.charCodeAt(i + 1) === 47 || text.charCodeAt(i + 1) === 42))
        throw fail("comments are not allowed");
      else if (c === 47 && text.charCodeAt(i + 1) === 47) {
        let start = i;
        i += 2;
        while (i < n) {
          let d = text.charCodeAt(i);
          if (d === 10 || d === 13)
            break;
          if (d === 8232 || d === 8233)
            throw fail("line comment containing U+2028 or U+2029", start);
          i++;
        }
      } else if (c === 47 && text.charCodeAt(i + 1) === 42) {
        let end = text.indexOf("*/", i + 2);
        if (end < 0)
          throw fail("unterminated block comment");
        i = end + 2;
      } else
        return;
    }
  }, parseString = () => {
    let out = "", from = ++i;
    for (;; ) {
      if (i >= n)
        throw fail("unterminated string");
      let c = text.charCodeAt(i);
      if (c === 34)
        return out += text.slice(from, i), i++, out;
      if (c < 32)
        throw fail("raw control character in string");
      if (c >= 55296 && c <= 57343) {
        let next = text.charCodeAt(i + 1);
        if (c > 56319 || !(next >= 56320 && next <= 57343))
          throw fail("lone surrogate in string");
        i += 2;
        continue;
      }
      if (c !== 92) {
        i++;
        continue;
      }
      out += text.slice(from, i);
      let e = text[i + 1];
      if (e !== void 0 && e !== "u" && Object.prototype.hasOwnProperty.call(SIMPLE_ESCAPES, e))
        out += SIMPLE_ESCAPES[e], i += 2;
      else if (e === "u") {
        let code = hex4(i + 2);
        if (i += 6, code >= 56320 && code <= 57343)
          throw fail("lone surrogate escape in string", i - 6);
        if (code >= 55296 && code <= 56319) {
          if (text[i] !== "\\" || text[i + 1] !== "u")
            throw fail("lone surrogate escape in string", i - 6);
          let low = hex4(i + 2);
          if (low < 56320 || low > 57343)
            throw fail("lone surrogate escape in string", i - 6);
          out += String.fromCharCode(code, low), i += 6;
        } else
          out += String.fromCharCode(code);
      } else
        throw fail("invalid escape in string");
      from = i;
    }
  }, hex4 = (at) => {
    let h = text.slice(at, at + 4);
    if (!HEX4.test(h))
      throw fail("invalid \\u escape in string", at - 2);
    return parseInt(h, 16);
  }, parseValue = (depth) => {
    if (skip(), i >= n)
      throw fail("unexpected end of input");
    let c = text[i];
    if (c === "{" || c === "[") {
      if (depth >= MAX_DEPTH)
        throw fail("nested too deep");
      return c === "{" ? parseObject(depth + 1) : parseArray(depth + 1);
    }
    if (c === '"')
      return parseString();
    if (c === "-" || c >= "0" && c <= "9") {
      NUMBER.lastIndex = i;
      let m = NUMBER.exec(text);
      if (m === null)
        throw fail("invalid number");
      return i += m[0].length, Number(m[0]);
    }
    for (let [word, value] of [
      ["true", !0],
      ["false", !1],
      ["null", null]
    ])
      if (text.startsWith(word, i))
        return i += word.length, value;
    throw fail("unexpected character");
  }, parseObject = (depth) => {
    i++;
    let obj = Object.create(null), comma = !1;
    for (;; ) {
      if (skip(), text[i] === "}") {
        if (json && comma)
          throw fail("trailing comma");
        return i++, obj;
      }
      if (text[i] !== '"')
        throw fail(i >= n ? "unterminated object" : 'expected a string key or "}"');
      let keyAt = i, key = parseString();
      if (skip(), text[i] !== ":")
        throw fail('expected ":"');
      i++;
      let value = parseValue(depth);
      if (Object.prototype.hasOwnProperty.call(obj, key))
        throw fail(`duplicate key ${quoteClip(key)}`, keyAt);
      if (obj[key] = value, skip(), comma = text[i] === ",", comma)
        i++;
      else if (text[i] === "}")
        return i++, obj;
      else
        throw fail(i >= n ? "unterminated object" : 'expected "," or "}"');
    }
  }, parseArray = (depth) => {
    i++;
    let arr = [], comma = !1;
    for (;; ) {
      if (skip(), text[i] === "]") {
        if (json && comma)
          throw fail("trailing comma");
        return i++, arr;
      }
      if (text[i] === ",")
        throw fail('unexpected ","');
      if (arr.push(parseValue(depth)), skip(), comma = text[i] === ",", comma)
        i++;
      else if (text[i] === "]")
        return i++, arr;
      else
        throw fail(i >= n ? "unterminated array" : 'expected "," or "]"');
    }
  }, value = parseValue(0);
  if (skip(), i < n)
    throw fail("unexpected content after the root value");
  return value;
}

// src/approvals/bun.ts
function parseBunApprovals(packageJson) {
  let doc;
  try {
    doc = parseJsonc(packageJson);
  } catch (e) {
    if (e instanceof LockfileError)
      throw new LockfileError(`package.json: ${e.message}`);
    throw e;
  }
  let td = typeof doc === "object" && doc !== null && !Array.isArray(doc) ? doc.trustedDependencies : void 0;
  if (td === void 0)
    return [];
  if (!Array.isArray(td) || td.some((n) => typeof n !== "string"))
    throw new LockfileError('package.json: "trustedDependencies" must be an array of strings (Bun refuses anything else)');
  return [...new Set(td)].sort().map((name) => ({ name, pm: "bun", via: "package.json#trustedDependencies" }));
}
var bunApprovals = {
  pm: "bun",
  async read(read) {
    let text = await read("package.json");
    return text === void 0 ? [] : parseBunApprovals(text);
  }
};

// src/approvals/deno.ts
import * as path2 from "node:path";

// src/lockfiles/names.ts
var SCOPED = /^(?:@([^/]+?)[/])?([^/]+?)$/, BLOCKED = ["node_modules", "favicon.ico"];
function isValidPackageName(name) {
  if (typeof name !== "string" || name.length === 0)
    return !1;
  if (name.length > 214)
    return !1;
  if (name.startsWith(".") || name.startsWith("_"))
    return !1;
  if (name.trim() !== name)
    return !1;
  if (BLOCKED.includes(name.toLowerCase()))
    return !1;
  try {
    if (encodeURIComponent(name) === name)
      return !0;
    let m = SCOPED.exec(name);
    return m !== null && m[1] !== void 0 && encodeURIComponent(m[1]) === m[1] && encodeURIComponent(m[2]) === m[2];
  } catch {
    return !1;
  }
}

// src/lockfiles/deno.ts
import * as path from "node:path";
var NUM = "(?:0|[1-9][0-9]{0,14})", PRE_ID = `(?:${NUM}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`, SEMVER = `${NUM}\\.${NUM}\\.${NUM}(?:-${PRE_ID}(?:\\.${PRE_ID})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?`, KEY = new RegExp(`^((?:@[^@/]+/)?[^@/]+)@(${SEMVER})((?:_[^_\\s]+)*)$`), SRI = /^(?:sha512-[A-Za-z0-9+/]{86}==|sha1-[A-Za-z0-9+/]{27}=)$/, SHASUM = /^[0-9a-f]{40}$/, PLAIN_URL = /^https?:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/, TOP = /* @__PURE__ */ new Set(["version", "specifiers", "jsr", "npm", "redirects", "remote", "workspace"]), V5_FIELDS = /* @__PURE__ */ new Set(["integrity", "tarball", "dependencies", "optionalDependencies", "optionalPeers", "os", "cpu", "deprecated", "scripts", "bin"]), V4_FIELDS = /* @__PURE__ */ new Set(["integrity", "dependencies"]), LISTS = /* @__PURE__ */ new Set(["dependencies", "optionalDependencies", "optionalPeers", "os", "cpu"]), FLAGS = /* @__PURE__ */ new Set(["deprecated", "scripts", "bin"]), WORKSPACE_KEYS = /* @__PURE__ */ new Set(["dependencies", "packageJson", "members", "links", "patches", "npmOverrides"]), isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v), isStrList = (v) => Array.isArray(v) && v.every((x) => typeof x === "string"), isStrMap = (v) => isObj(v) && Object.values(v).every((x) => typeof x === "string"), shasumSri = (hex) => `sha1-${Buffer.from(hex, "hex").toString("base64")}`;
function registryLayout(url, name, version) {
  return url.slice(url.indexOf("/", url.indexOf("//") + 2)).endsWith(`/${name}/-/${name.slice(name.lastIndexOf("/") + 1)}-${version}.tgz`);
}
function checkWorkspace(ws, fail) {
  let bad = () => fail('has an invalid "workspace"');
  if (ws === void 0)
    return /* @__PURE__ */ new Set;
  if (!isObj(ws))
    throw bad();
  let member = (m) => {
    if (!isObj(m))
      throw bad();
    for (let [k, v] of Object.entries(m))
      if (k === "dependencies") {
        if (!isStrList(v))
          throw bad();
      } else if (k === "packageJson") {
        if (!isObj(v))
          throw bad();
        for (let [pk, pv] of Object.entries(v))
          if (pk === "dependencies" ? !isStrList(pv) : pk !== "overrides")
            throw bad();
      } else
        throw bad();
  }, links = /* @__PURE__ */ new Set;
  for (let [k, v] of Object.entries(ws)) {
    if (!WORKSPACE_KEYS.has(k))
      throw bad();
    if (k === "dependencies" || k === "packageJson")
      member({ [k]: v });
    else if (k === "members") {
      if (!isObj(v))
        throw bad();
      for (let m of Object.values(v))
        member(m);
    } else if (k === "links" || k === "patches") {
      if (!isObj(v))
        throw bad();
      for (let [lk, lv] of Object.entries(v)) {
        if (!isObj(lv))
          throw bad();
        links.add(lk);
      }
    }
  }
  return links;
}
function checkSections(doc, fail) {
  let bad = (k) => fail(`has an invalid ${quoteClip(k)}`);
  for (let k of ["specifiers", "redirects", "remote"])
    if (doc[k] !== void 0 && !isStrMap(doc[k]))
      throw bad(k);
  let jsr = doc.jsr;
  if (jsr !== void 0) {
    if (!isObj(jsr))
      throw bad("jsr");
    for (let v of Object.values(jsr)) {
      if (!isObj(v) || typeof v.integrity !== "string")
        throw bad("jsr");
      for (let [f, x] of Object.entries(v))
        if (f !== "integrity" && !(f === "dependencies" && isStrList(x)))
          throw bad("jsr");
    }
  }
}
var denoAdapter = {
  pm: "deno",
  filenames: ["deno.lock"],
  parse(content, lockfilePath) {
    let doc;
    try {
      doc = parseJsonc(content, { json: !0 });
    } catch (e) {
      if (e instanceof LockfileError)
        throw new LockfileError(`${lockfilePath}: ${e.message}`);
      throw e;
    }
    let fail = (what) => new LockfileError(`${lockfilePath}: ${what}`);
    if (!isObj(doc))
      throw fail("not a lockfile object");
    let version = doc.version;
    if (version !== "5" && version !== "4")
      throw fail(`unsupported deno.lock version ${typeof version === "string" ? quoteClip(version) : String(version)} (Deno 2.x writes "5", earlier releases "4")`);
    for (let k of Object.keys(doc))
      if (!TOP.has(k))
        throw fail(`unknown top-level key ${quoteClip(k)}`);
    checkSections(doc, fail);
    let links = checkWorkspace(doc.workspace, fail), npm = doc.npm ?? {};
    if (!isObj(npm))
      throw fail('has an invalid "npm"');
    let fields = version === "5" ? V5_FIELDS : V4_FIELDS, lines = /* @__PURE__ */ new Map;
    try {
      let at = /^[ \t]*"npm"[ \t]*:/m.exec(content)?.index ?? 0, before = content.slice(0, at).split(`
`).length - 1;
      for (let [k, l] of objectKeyLines(content.slice(at)))
        lines.set(k, l + before);
    } catch {}
    let out = [];
    for (let [key, raw] of Object.entries(npm)) {
      let bad = (what) => fail(`npm entry ${quoteClip(key)} ${what}`), m = KEY.exec(key);
      if (m === null || !isValidPackageName(m[1]))
        throw fail(`has an invalid npm package key ${quoteClip(key)}`);
      let name = m[1], ver = m[2];
      if (!isObj(raw))
        throw bad("is not an object");
      for (let [f, v] of Object.entries(raw)) {
        if (!fields.has(f))
          throw bad(`has an unknown field ${quoteClip(f)}`);
        if (!(LISTS.has(f) ? isStrList(v) : FLAGS.has(f) ? typeof v === "boolean" : typeof v === "string"))
          throw bad(`has an invalid field ${quoteClip(f)}`);
      }
      let pkg = {
        name,
        version: ver,
        source: "registry",
        hasInstallScript: version === "4" ? "unknown" : raw.scripts === !0,
        lockfile: lockfilePath
      }, line = lines.get(key);
      if (line !== void 0)
        pkg.line = line;
      if (links.has(`npm:${name}@${ver}`)) {
        pkg.source = "link", pkg.resolved = "deno.json#links", out.push(pkg);
        continue;
      }
      let integrity = raw.integrity;
      if (integrity !== void 0)
        if (SRI.test(integrity))
          pkg.integrity = integrity;
        else if (SHASUM.test(integrity))
          pkg.integrity = shasumSri(integrity);
        else
          throw bad("has an integrity Deno cannot check (one sha512 or sha1 SRI, or a lower-case sha1 hex shasum)");
      let tarball = raw.tarball;
      if (tarball !== void 0) {
        if (!PLAIN_URL.test(tarball))
          throw bad("has a tarball that is not a plain http(s) URL");
        if (pkg.resolved = tarball, !registryLayout(tarball, name, ver))
          pkg.source = "tarball";
      }
      out.push(pkg);
    }
    return out;
  },
  refine: refineConfig
};
async function readDenoConfig(read, dir) {
  for (let name of ["deno.json", "deno.jsonc"]) {
    let file = dir === "" || dir === "." ? name : `${dir}/${name}`, text = await read(file);
    if (text === void 0)
      continue;
    let fail = (what) => new LockfileError(`${file}: ${what}`);
    if (/\r(?!\n)|[\u2028\u2029]/.test(text))
      throw fail("a carriage return without a line feed, U+2028 or U+2029 is not allowed");
    let doc;
    try {
      doc = parseJsonc(text);
    } catch (e) {
      if (e instanceof LockfileError)
        throw fail(e.message);
      throw e;
    }
    if (!isObj(doc))
      throw fail("not an object");
    return { file, doc };
  }
  return;
}
async function refineConfig(pkgs, read, lockfilePath) {
  let dir = path.posix.dirname(lockfilePath), cfg = await readDenoConfig(read, dir);
  if (cfg !== void 0) {
    let lock = cfg.doc.lock, fail = (what) => new LockfileError(`${cfg.file} "lock" ${what}`), where;
    if (lock === !1)
      throw fail("turns the lockfile off: Deno resolves every dependency afresh");
    if (typeof lock === "string")
      where = lock;
    else if (isObj(lock)) {
      for (let [k, v] of Object.entries(lock))
        if (!(k === "path" && typeof v === "string" || k === "frozen" && typeof v === "boolean"))
          throw fail("is not one Deno reads");
      where = lock.path;
    } else if (lock !== void 0 && lock !== !0)
      throw fail("is not one Deno reads");
    if (where !== void 0) {
      let w = where, absolute = w.startsWith("/") || /^[A-Za-z]:/.test(w) || w.includes("\\"), rel = path.posix.normalize(path.posix.join(dir, w));
      if (absolute || rel !== path.posix.normalize(lockfilePath))
        throw fail(`points Deno at ${quoteClip(where)}, not ${quoteClip(lockfilePath)}`);
    }
  }
  let linked = pkgs.filter((p) => p.source === "link");
  if (linked.length > 0) {
    let has = (k) => Array.isArray(cfg?.doc[k]) && cfg.doc[k].length > 0;
    if (!has("links") && !has("patch"))
      throw new LockfileError(`${lockfilePath} links ${quoteClip(`${linked[0].name}@${linked[0].version}`)} but deno.json has no "links": Deno would not link it`);
  }
  return pkgs;
}

// src/approvals/deno.ts
var NPM_REQ = /^npm:((?:@[A-Za-z0-9][A-Za-z0-9._~-]*\/)?[A-Za-z0-9][A-Za-z0-9._~-]*)(?:@.*)?$/, isObj2 = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function approvalsOf(doc, file) {
  let fail = () => new LockfileError(`${file}: "allowScripts" is not one Deno reads (true, false, a list of "npm:<name>" strings, or { "allow", "deny" })`), names = (v) => {
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
      throw fail();
    return v.map((x) => NPM_REQ.exec(x)?.[1]).filter((x) => x !== void 0);
  }, cfg = doc.allowScripts, allow = [], deny = [];
  if (cfg === void 0 || cfg === null || typeof cfg === "boolean")
    allow = [];
  else if (Array.isArray(cfg))
    allow = names(cfg);
  else if (isObj2(cfg)) {
    for (let k of Object.keys(cfg))
      if (k !== "allow" && k !== "deny")
        throw fail();
    let a = cfg.allow;
    if (a !== void 0 && typeof a !== "boolean")
      allow = names(a);
    if (cfg.deny !== void 0)
      deny = names(cfg.deny);
  } else
    throw fail();
  let no = new Set(deny);
  return [...new Set(allow)].filter((n) => !no.has(n)).sort().map((name) => ({ name, pm: "deno", via: `${file}#allowScripts` }));
}
var denoApprovals = {
  pm: "deno",
  async read(read, lockfiles) {
    let locks = (lockfiles ?? []).filter((p) => path2.posix.basename(p) === "deno.lock"), dirs = [...new Set(locks.length === 0 ? [""] : locks.map((p) => path2.posix.dirname(p)))], out = [];
    for (let dir of dirs) {
      let cfg = await readDenoConfig(read, dir);
      if (cfg !== void 0)
        out.push(...approvalsOf(cfg.doc, cfg.file));
    }
    return out;
  }
};

// src/core/model.ts
var SCRIPT_NAMES = ["preinstall", "install", "postinstall"], SEVERITY = {
  CHANGED_APPROVED: "high",
  NEW_SCRIPTED: "high",
  UNVERIFIABLE: "high",
  PENDING: "warn",
  INCOMPLETE: "warn",
  PM_APPROVED_UNPINNED: "info",
  STALE_PIN: "info"
};

class UsageError extends Error {
  name = "UsageError";
}

// src/approvals/npm.ts
function parseAllowScripts(pkgJson) {
  let doc;
  try {
    doc = JSON.parse(pkgJson.charCodeAt(0) === 65279 ? pkgJson.slice(1) : pkgJson);
  } catch {
    throw new UsageError("package.json: invalid JSON");
  }
  let allow = doc?.allowScripts;
  if (typeof allow !== "object" || allow === null || Array.isArray(allow))
    return [];
  let yes = /* @__PURE__ */ new Set, no = /* @__PURE__ */ new Set;
  for (let [key, val] of Object.entries(allow)) {
    let at = key.lastIndexOf("@"), name = at > 0 ? key.slice(0, at) : key;
    if (name === "")
      throw new UsageError(`package.json: bad allowScripts key ${quoteClip(key)}`);
    if (val === !0)
      yes.add(name);
    else if (val === !1)
      no.add(name);
  }
  return [...yes].filter((n) => !no.has(n)).sort().map((name) => ({ name, pm: "npm", via: "package.json#allowScripts" }));
}
var npmApprovals = {
  pm: "npm",
  async read(read) {
    let text = await read("package.json");
    return text === void 0 ? [] : parseAllowScripts(text);
  }
};

// node_modules/yaml/dist/index.js
var composer = require_composer(), Document = require_Document(), Schema = require_Schema(), errors = require_errors(), Alias = require_Alias(), identity = require_identity(), Pair = require_Pair(), Scalar = require_Scalar(), YAMLMap = require_YAMLMap(), YAMLSeq = require_YAMLSeq(), cst = require_cst(), lexer = require_lexer(), lineCounter = require_line_counter(), parser = require_parser(), publicApi = require_public_api(), visit = require_visit();
var $Composer = composer.Composer, $Document = Document.Document, $Schema = Schema.Schema, { YAMLError: $YAMLError, YAMLParseError: $YAMLParseError, YAMLWarning: $YAMLWarning } = errors, $Alias = Alias.Alias, { isAlias: $isAlias, isCollection: $isCollection, isDocument: $isDocument, isMap: $isMap, isNode: $isNode, isPair: $isPair, isScalar: $isScalar, isSeq: $isSeq } = identity, $Pair = Pair.Pair, $Scalar = Scalar.Scalar, $YAMLMap = YAMLMap.YAMLMap, $YAMLSeq = YAMLSeq.YAMLSeq;
var $Lexer = lexer.Lexer, $LineCounter = lineCounter.LineCounter, $Parser = parser.Parser, { parse: $parse, parseAllDocuments: $parseAllDocuments, parseDocument: $parseDocument, stringify: $stringify } = publicApi, { visit: $visit, visitAsync: $visitAsync } = visit;

// src/util/yamlstrict.ts
class StrictYamlError extends Error {
  name = "StrictYamlError";
}
var SUBSET_BAD_CHAR = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029\ufeff\t]|\r(?!\n)/, SUBSET_DOC_MARKER = /^(?:---|\.\.\.)/m;
function checkSubsetScalar(n, text, singleQuotes = !1) {
  let r = n.range;
  if (r === void 0 || r === null)
    throw new StrictYamlError("invalid YAML (SUBSET_SCALAR)");
  let raw = text.slice(r[0], r[1]);
  if (raw.includes(`
`) || raw.includes("\r"))
    throw new StrictYamlError("invalid YAML (SUBSET_MULTILINE)");
  if (n.type === $Scalar.PLAIN) {
    if (raw === "" || raw !== n.value)
      throw new StrictYamlError("invalid YAML (SUBSET_PLAIN)");
  } else if (n.type === $Scalar.QUOTE_DOUBLE) {
    let v;
    try {
      v = JSON.parse(raw);
    } catch {
      throw new StrictYamlError("invalid YAML (SUBSET_QUOTED)");
    }
    if (typeof v !== "string" || v !== n.value)
      throw new StrictYamlError("invalid YAML (SUBSET_QUOTED)");
  } else if (singleQuotes && n.type === $Scalar.QUOTE_SINGLE) {
    if (!(raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'") && /^(?:[^']|'')*$/.test(raw.slice(1, -1))) || raw.slice(1, -1).replaceAll("''", "'") !== n.value)
      throw new StrictYamlError("invalid YAML (SUBSET_QUOTED)");
  } else
    throw new StrictYamlError("invalid YAML (SUBSET_SCALAR_STYLE)");
}
function parseStrictYaml(content, opts = {}) {
  let text = content.charCodeAt(0) === 65279 ? content.slice(1) : content, subset = opts.yarnSubset === !0;
  if (subset && SUBSET_BAD_CHAR.test(text))
    throw new StrictYamlError("invalid YAML (SUBSET_CHAR)");
  if (subset && SUBSET_DOC_MARKER.test(text))
    throw new StrictYamlError("invalid YAML (SUBSET_DOCUMENT_MARKER)");
  let schema = opts.failsafe === !0 ? "failsafe" : "core", doc = $parseDocument(text, { version: "1.2", schema, merge: !1, uniqueKeys: !1, strict: !0 }), err = doc.errors[0];
  if (err !== void 0)
    throw new StrictYamlError(`invalid YAML (${err.code})`);
  if (doc.directives.yaml.explicit || Object.keys(doc.directives.tags).some((k) => k !== "!" && k !== "!!"))
    throw new StrictYamlError("invalid YAML (DIRECTIVE)");
  let stack = [doc.contents];
  while (stack.length > 0) {
    let n = stack.pop();
    if (n === null || n === void 0)
      continue;
    if ($isAlias(n))
      throw new StrictYamlError("invalid YAML (ALIAS)");
    if (n.tag !== void 0)
      throw new StrictYamlError("invalid YAML (TAG)");
    if (subset && n.anchor !== void 0)
      throw new StrictYamlError("invalid YAML (SUBSET_ANCHOR)");
    if (subset && $isScalar(n))
      checkSubsetScalar(n, text, opts.singleQuotes === !0);
    if ($isMap(n)) {
      if (subset && n.flow === !0)
        throw new StrictYamlError("invalid YAML (SUBSET_FLOW)");
      let keys = /* @__PURE__ */ new Set;
      for (let item of n.items) {
        let k = item.key;
        if (!$isScalar(k))
          throw new StrictYamlError("invalid YAML (NON_SCALAR_KEY)");
        if (subset) {
          if (k.anchor !== void 0)
            throw new StrictYamlError("invalid YAML (SUBSET_ANCHOR)");
          if (checkSubsetScalar(k, text, opts.singleQuotes === !0), item.value === null || item.value === void 0)
            throw new StrictYamlError("invalid YAML (SUBSET_EMPTY)");
        }
        if (k.value === "<<")
          throw new StrictYamlError("invalid YAML (MERGE_KEY)");
        if (k.tag !== void 0)
          throw new StrictYamlError("invalid YAML (TAG)");
        let id = k.value === null ? "" : String(k.value);
        if (keys.has(id))
          throw new StrictYamlError("invalid YAML (DUPLICATE_KEY)");
        keys.add(id), stack.push(item.value);
      }
    } else if (!$isScalar(n) && "items" in n && Array.isArray(n.items)) {
      if (subset && (opts.sequences !== !0 || n.flow === !0))
        throw new StrictYamlError("invalid YAML (SUBSET_SEQUENCE)");
      for (let it of n.items)
        stack.push(it);
    }
  }
  try {
    return doc.toJS({ maxAliasCount: 0 });
  } catch {
    throw new StrictYamlError("invalid YAML (ALIAS)");
  }
}
var isObj3 = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

// src/approvals/pnpm.ts
var WS = "pnpm-workspace.yaml", PJ = "package.json#pnpm";
function nameOf(matcher, where) {
  let at = matcher.lastIndexOf("@"), name = at > 0 ? matcher.slice(0, at) : matcher;
  if (name === "")
    throw new UsageError(`${where}: bad matcher ${quoteClip(matcher)}`);
  return name;
}
function list(v, field, where) {
  if (v === void 0 || v === null)
    return [];
  if (!Array.isArray(v))
    throw new UsageError(`${where}: ${quoteClip(field)} is not a list`);
  return v.map((x) => {
    if (typeof x !== "string")
      throw new UsageError(`${where}: ${quoteClip(field)} has a non-string entry`);
    return nameOf(x, where);
  });
}
function loadWorkspace(text) {
  let v;
  try {
    v = parseStrictYaml(text);
  } catch (e) {
    if (e instanceof StrictYamlError)
      throw new UsageError(`${WS}: ${e.message}`);
    throw e;
  }
  if (v === null || v === void 0)
    return {};
  if (!isObj3(v))
    throw new UsageError(`${WS}: not a mapping`);
  return v;
}
function loadPackageJson(text) {
  let doc;
  try {
    doc = JSON.parse(text.charCodeAt(0) === 65279 ? text.slice(1) : text);
  } catch {
    throw new UsageError("package.json: invalid JSON");
  }
  let p = isObj3(doc) ? doc.pnpm : void 0;
  if (p === void 0)
    return {};
  if (!isObj3(p))
    throw new UsageError('package.json: "pnpm" is not an object');
  return p;
}
function parsePnpmApprovals(workspaceYaml, packageJson) {
  let ws = workspaceYaml === void 0 ? {} : loadWorkspace(workspaceYaml), pj = packageJson === void 0 ? {} : loadPackageJson(packageJson), yes = /* @__PURE__ */ new Map, no = /* @__PURE__ */ new Set, allow = (name, via) => {
    if (!yes.has(name))
      yes.set(name, via);
  }, ab = ws.allowBuilds;
  if (ab !== void 0 && ab !== null) {
    if (!isObj3(ab))
      throw new UsageError(`${WS}: "allowBuilds" is not a mapping`);
    for (let [matcher, val] of Object.entries(ab)) {
      let name = nameOf(matcher, WS);
      if (val === !0)
        allow(name, `${WS}#allowBuilds`);
      else if (val === !1)
        no.add(name);
    }
  }
  for (let [src, obj, where] of [
    [WS, ws, WS],
    [PJ, pj, "package.json"]
  ]) {
    for (let n of list(obj.onlyBuiltDependencies, "onlyBuiltDependencies", where))
      allow(n, src === WS ? `${WS}#onlyBuiltDependencies` : `${PJ}.onlyBuiltDependencies`);
    for (let f of ["neverBuiltDependencies", "ignoredBuiltDependencies"])
      for (let n of list(obj[f], f, where))
        no.add(n);
  }
  return [...yes].filter(([n]) => !no.has(n)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, via]) => ({ name, pm: "pnpm", via }));
}
var pnpmApprovals = {
  pm: "pnpm",
  async read(read) {
    return parsePnpmApprovals(await read(WS), await read("package.json"));
  }
};

// src/approvals/yarn.ts
var yarnClassicApprovals = {
  pm: "yarn-classic",
  async read() {
    return [];
  }
}, NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i, EXACT = /^v?(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
function scriptsDisabled(rcText) {
  if (rcText === void 0)
    return !1;
  let rc;
  try {
    rc = parseStrictYaml(rcText, { failsafe: !0, yarnSubset: !0, sequences: !0 });
  } catch (e) {
    if (e instanceof StrictYamlError)
      return !1;
    throw e;
  }
  if (!isObj3(rc))
    return !1;
  let v = rc.enableScripts;
  return v === "false" || v === "0";
}
function metaName(key) {
  let at = key.indexOf("@", 1), name = at < 0 ? key : key.slice(0, at);
  if (name.length > 214 || !NAME.test(name))
    return;
  if (at >= 0 && !EXACT.test(key.slice(at + 1)))
    return;
  return name;
}
function parseYarnBerryApprovals(rcText, packageJson) {
  if (!scriptsDisabled(rcText) || packageJson === void 0)
    return [];
  let doc;
  try {
    doc = JSON.parse(packageJson.charCodeAt(0) === 65279 ? packageJson.slice(1) : packageJson);
  } catch {
    throw new UsageError("package.json: invalid JSON");
  }
  let meta = isObj3(doc) ? doc.dependenciesMeta : void 0;
  if (!isObj3(meta))
    return [];
  let yes = /* @__PURE__ */ new Set, no = /* @__PURE__ */ new Set;
  for (let [key, val] of Object.entries(meta)) {
    let name = metaName(key);
    if (name === void 0 || !isObj3(val))
      continue;
    if (val.built === !0)
      yes.add(name);
    else if (val.built === !1)
      no.add(name);
  }
  return [...yes].filter((n) => !no.has(n)).sort().map((name) => ({ name, pm: "yarn-berry", via: "package.json#dependenciesMeta.built" }));
}
var yarnBerryApprovals = {
  pm: "yarn-berry",
  async read(read) {
    return parseYarnBerryApprovals(await read(".yarnrc.yml"), await read("package.json"));
  }
};

// src/approvals/index.ts
var readers = [npmApprovals, pnpmApprovals, yarnClassicApprovals, yarnBerryApprovals, bunApprovals, denoApprovals];
async function readApprovals(pms, read, lockfiles) {
  let out = [];
  for (let r of readers)
    if (pms.includes(r.pm))
      out.push(...await r.read(read, lockfiles));
  return out;
}

// src/lockfiles/bun.ts
import * as path3 from "node:path";

// src/core/canonical.ts
import { createHash } from "node:crypto";
function normalizeEol(s) {
  return s.replace(/\r\n?/g, `
`);
}
function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}
function canon(v) {
  if (v === null)
    return "null";
  switch (typeof v) {
    case "string":
    case "boolean":
      return JSON.stringify(v);
    case "number":
      if (!Number.isFinite(v))
        throw TypeError("canonicalJson: non-finite number");
      return JSON.stringify(v);
    case "object": {
      if (Array.isArray(v))
        return `[${v.map(canon).join(",")}]`;
      let o = v, parts = [];
      for (let k of Object.keys(o).sort()) {
        if (o[k] === void 0)
          continue;
        parts.push(`${JSON.stringify(k)}:${canon(o[k])}`);
      }
      return `{${parts.join(",")}}`;
    }
    default:
      throw TypeError(`canonicalJson: unsupported value of type ${typeof v}`);
  }
}
function canonicalJson(v) {
  return canon(v);
}

// src/registry/integrity.ts
import { createHash as createHash2, timingSafeEqual } from "node:crypto";
var TOKEN = /^(sha512|sha384|sha256|sha1)-([A-Za-z0-9+/]+={0,2})$/, tokensOf = (sri) => sri.split(/[ \t\n\r\f\v]+/).filter((t) => t !== "");
function strictDigests(sri) {
  let out = /* @__PURE__ */ new Map, tokens = tokensOf(sri);
  if (tokens.length === 0)
    return;
  for (let t of tokens) {
    let m = TOKEN.exec(t);
    if (m === null)
      return;
    let algo = m[1], l = out.get(algo);
    if (l === void 0)
      out.set(algo, [m[2]]);
    else if (!l.includes(m[2]))
      l.push(m[2]);
  }
  return out;
}
function conflictingAlgo(sri) {
  if (sri === void 0)
    return;
  let seen = /* @__PURE__ */ new Map;
  for (let t of tokensOf(sri)) {
    let m = /^(sha512|sha384|sha256|sha1)-([^?]+)/.exec(t);
    if (m === null)
      continue;
    let s = seen.get(m[1]) ?? /* @__PURE__ */ new Set;
    if (s.add(m[2]), seen.set(m[1], s), s.size > 1)
      return m[1];
  }
  return;
}
function sriConflict(sri) {
  return conflictingAlgo(sri) !== void 0;
}
function hasSri(sri) {
  if (sri === void 0)
    return !1;
  let d = strictDigests(sri);
  return d !== void 0 && [...d.values()].every((l) => l.length === 1);
}
function verifySri(bytes, sri) {
  if (!hasSri(sri))
    return !1;
  for (let [algo, [b64]] of strictDigests(sri)) {
    let actual = createHash2(algo).update(bytes).digest(), expected = Buffer.from(b64, "base64");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      return !1;
  }
  return !0;
}
function sriProblem(sri) {
  if (sri === void 0 || tokensOf(sri).length === 0)
    return "no integrity";
  let algo = conflictingAlgo(sri);
  if (algo !== void 0)
    return `more than one ${algo} digest`;
  let bad = tokensOf(sri).find((t) => !TOKEN.test(t));
  if (bad !== void 0)
    return `a token that is not a plain sha512, sha384, sha256 or sha1 SRI (${bad.length > 40 ? `${bad.slice(0, 40)}...` : bad})`;
  return;
}

// src/lockfiles/bun.ts
var NUM2 = "(?:0|[1-9][0-9]{0,14})", PRE_ID2 = `(?:${NUM2}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`, SEMVER2 = new RegExp(`^${NUM2}\\.${NUM2}\\.${NUM2}(?:-${PRE_ID2}(?:\\.${PRE_ID2})*)?$`), COMMIT = /^[0-9a-f]{40}$/, SRI2 = /^(?:sha1-[A-Za-z0-9+/]{27}=|sha256-[A-Za-z0-9+/]{43}=|sha384-[A-Za-z0-9+/]{64}|sha512-[A-Za-z0-9+/]{86}==)$/, GITHUB = /^github:([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)#([A-Za-z0-9._/-]+)$/, REMOTE_TARBALL = /^https?:\/\/[^\s#?\\]+\.(?:tgz|tar\.gz)$/, LOCAL_TARBALL = /^[^\s:#?\\]+\.(?:tgz|tar\.gz)$/, GIT_REPO = /^git\+[a-z][a-z0-9+.-]*:[^\s#]+$/, PLAIN_URL2 = /^https?:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/, NO_CONTROL = /^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, TOP2 = /* @__PURE__ */ new Set(["lockfileVersion", "configVersion", "workspaces", "trustedDependencies", "patchedDependencies", "overrides", "catalog", "catalogs", "packages"]), DEP_GROUPS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"], WORKSPACE_FIELDS = /* @__PURE__ */ new Set(["name", "version", ...DEP_GROUPS, "optionalPeers", "bin", "binDir"]), META_FIELDS = /* @__PURE__ */ new Set([...DEP_GROUPS, "optionalPeers", "os", "cpu", "libc", "bin", "binDir", "hasInstallScript", "bundled"]), isObj4 = (v) => typeof v === "object" && v !== null && !Array.isArray(v), isStrMap2 = (v) => isObj4(v) && Object.values(v).every((x) => typeof x === "string"), isStrList2 = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
function keyNames(key) {
  let parts = key.split("/"), names = [];
  for (let k = 0;k < parts.length; k++) {
    let name = parts[k].startsWith("@") ? `${parts[k]}/${parts[++k] ?? ""}` : parts[k];
    if (!isValidPackageName(name))
      return;
    names.push(name);
  }
  return names.length > 0 ? names : void 0;
}
function splitIdent(ident) {
  let at = ident.indexOf("@", 1);
  if (at < 0)
    return;
  let name = ident.slice(0, at);
  return isValidPackageName(name) ? { name, res: ident.slice(at + 1) } : void 0;
}
function registryLayout2(url, name, version) {
  if (!PLAIN_URL2.test(url))
    return !1;
  return url.slice(url.indexOf("/", url.indexOf("//") + 2)).endsWith(`/${name}/-/${name.slice(name.lastIndexOf("/") + 1)}-${version}.tgz`);
}
var bunAdapter = {
  pm: "bun",
  filenames: ["bun.lock"],
  parse(content, lockfilePath) {
    let doc;
    try {
      doc = parseJsonc(content);
    } catch (e) {
      if (e instanceof LockfileError)
        throw new LockfileError(`${lockfilePath}: ${e.message}`);
      throw e;
    }
    let fail = (what) => new LockfileError(`${lockfilePath}: ${what}`);
    if (!isObj4(doc))
      throw fail("not a lockfile object");
    for (let k of Object.keys(doc))
      if (!TOP2.has(k))
        throw fail(`unknown top-level key ${quoteClip(k)}`);
    let lv = doc.lockfileVersion;
    if (lv !== 1 && lv !== 2)
      throw fail("unsupported lockfileVersion (Bun 1.4.4 writes 1 or 2)");
    let cv = doc.configVersion;
    if (cv !== void 0 && cv !== 0 && cv !== 1)
      throw fail("unsupported configVersion");
    checkWorkspaces(doc.workspaces, fail);
    let workspacePaths = new Set(Object.keys(doc.workspaces).filter((p) => p !== ""));
    if (doc.trustedDependencies !== void 0 && !isStrList2(doc.trustedDependencies))
      throw fail('invalid "trustedDependencies"');
    for (let k of ["patchedDependencies", "overrides", "catalog"])
      if (doc[k] !== void 0 && !isStrMap2(doc[k]))
        throw fail(`invalid ${quoteClip(k)}`);
    let catalogs = doc.catalogs;
    if (catalogs !== void 0 && !(isObj4(catalogs) && Object.values(catalogs).every(isStrMap2)))
      throw fail('invalid "catalogs"');
    let packages = doc.packages;
    if (!isObj4(packages))
      throw fail('missing or invalid "packages"');
    let lines = /* @__PURE__ */ new Map;
    try {
      lines = objectKeyLines(content, "[");
    } catch {}
    let out = [], byIdent = /* @__PURE__ */ new Map;
    for (let [key, raw] of Object.entries(packages)) {
      let bad = (what) => fail(`entry ${quoteClip(key)} ${what}`), names = keyNames(key);
      if (names === void 0)
        throw bad("has an invalid key");
      let t = tuple(raw, workspacePaths, bad), ident = raw[0], same = sameIdentForm(raw), seen = byIdent.get(ident);
      if (seen === void 0)
        byIdent.set(ident, same);
      else if (seen !== same)
        throw bad(`repeats the ident ${quoteClip(ident)} of an earlier entry with a different tuple (Bun reads only the first)`);
      if (t.meta?.bundled === !0 && names.length > 1 && shippedByParent(packages, names))
        continue;
      let pkg = {
        name: t.name,
        version: t.version,
        source: t.source,
        hasInstallScript: t.meta?.hasInstallScript === !0 ? !0 : "unknown",
        lockfile: lockfilePath
      };
      if (t.resolved !== void 0)
        pkg.resolved = t.resolved;
      if (t.integrity !== void 0)
        pkg.integrity = t.integrity;
      if (t.commit !== void 0)
        pkg.commit = t.commit;
      let line = lines.get(key);
      if (line !== void 0)
        pkg.line = line;
      out.push(pkg);
    }
    return out;
  },
  refine: refinePatches
};
function shippedByParent(packages, names) {
  let parent = packages[names.slice(0, -1).join("/")], ident = Array.isArray(parent) ? parent[0] : void 0, id = typeof ident === "string" ? splitIdent(ident) : void 0;
  if (id === void 0)
    return !1;
  return SEMVER2.test(id.res) || (id.res.startsWith("http://") || id.res.startsWith("https://")) && REMOTE_TARBALL.test(id.res);
}
function sameIdentForm(raw) {
  return JSON.stringify(raw.map((x) => {
    if (!isObj4(x) || !("bundled" in x))
      return x;
    let rest = { ...x };
    return delete rest.bundled, rest;
  }));
}
function checkWorkspaces(ws, fail) {
  if (!isObj4(ws) || !isObj4(ws[""]))
    throw fail('missing or invalid "workspaces"');
  for (let [p, w] of Object.entries(ws)) {
    let bad = () => fail(`invalid "workspaces" entry ${quoteClip(p)}`);
    if (!isObj4(w))
      throw bad();
    for (let [f, v] of Object.entries(w)) {
      if (!WORKSPACE_FIELDS.has(f))
        throw bad();
      if (!(f === "name" || f === "version" || f === "binDir" ? typeof v === "string" : f === "optionalPeers" ? isStrList2(v) : isStrMap2(v)))
        throw bad();
    }
  }
}
function checkMeta(meta, bad) {
  if (!isObj4(meta))
    throw bad("has invalid metadata (expected an object)");
  for (let [f, v] of Object.entries(meta)) {
    if (!META_FIELDS.has(f))
      throw bad(`has an unknown metadata field ${quoteClip(f)}`);
    let ok;
    if (f === "hasInstallScript" || f === "bundled")
      ok = v === !0;
    else if (f === "os" || f === "cpu" || f === "libc")
      ok = typeof v === "string" || isStrList2(v);
    else if (f === "optionalPeers")
      ok = isStrList2(v);
    else if (f === "binDir")
      ok = typeof v === "string";
    else
      ok = isStrMap2(v);
    if (!ok)
      throw bad(`has an invalid metadata field ${quoteClip(f)}`);
  }
  return meta;
}
function integrityOf(v, bad) {
  if (typeof v !== "string")
    throw bad("has an invalid integrity (expected a string)");
  if (v === "")
    return;
  if (!SRI2.test(v))
    throw bad("has an integrity that is not one canonical sha1/sha256/sha384/sha512 SRI");
  return v;
}
function tuple(raw, workspaces, bad) {
  if (!Array.isArray(raw))
    throw bad("is not an array");
  let ident = raw[0];
  if (typeof ident !== "string")
    throw bad("has no ident");
  if (!NO_CONTROL.test(ident))
    throw bad("has a control character in its ident");
  let id = splitIdent(ident);
  if (id === void 0)
    throw bad(`has an invalid ident ${quoteClip(ident)}`);
  let { name, res } = id, len = (n) => {
    if (raw.length !== n)
      throw bad(`has ${raw.length} elements; Bun writes ${n === 1 ? "1 element" : `${n} elements`} for this resolution`);
  };
  if (res.startsWith("workspace:")) {
    len(1);
    let p = res.slice(10);
    if (!workspaces.has(p))
      throw bad(`names a workspace not in "workspaces": ${quoteClip(p)}`);
    return { name, version: res, source: "workspace", resolved: res };
  }
  if (res.startsWith("link:") || res.startsWith("file:")) {
    if (len(2), res.indexOf(":") === res.length - 1)
      throw bad("has an empty path");
    return { name, version: res, source: "file", resolved: res, meta: checkMeta(raw[1], bad) };
  }
  if (res.startsWith("git+")) {
    len(3);
    let hash = res.indexOf("#"), repo = hash < 0 ? res : res.slice(0, hash);
    if (!GIT_REPO.test(repo))
      throw bad(`has an invalid git resolution ${quoteClip(res)}`);
    let meta = checkMeta(raw[1], bad);
    if (typeof raw[2] !== "string")
      throw bad("has an invalid git commit slot");
    let t = { name, version: res, source: "git", resolved: repo, meta };
    if (COMMIT.test(raw[2]))
      t.commit = raw[2];
    return t;
  }
  if (res.startsWith("github:")) {
    len(4);
    let m = GITHUB.exec(res);
    if (m === null)
      throw bad(`has an invalid github resolution ${quoteClip(res)}`);
    let meta = checkMeta(raw[1], bad);
    if (typeof raw[2] !== "string")
      throw bad("has an invalid github tag slot");
    let integrity = integrityOf(raw[3], bad);
    if (integrity !== void 0)
      return { name, version: res, source: "tarball", resolved: res, integrity, meta };
    let t = { name, version: res, source: "git", resolved: res, meta };
    if (COMMIT.test(m[3]))
      t.commit = m[3];
    return t;
  }
  if (res.startsWith("http://") || res.startsWith("https://")) {
    if (len(3), !REMOTE_TARBALL.test(res))
      throw bad(`has a remote tarball resolution that does not end in .tgz or .tar.gz: ${quoteClip(res)}`);
    let t = { name, version: res, source: "tarball", resolved: res, meta: checkMeta(raw[1], bad) }, integrity = integrityOf(raw[2], bad);
    if (integrity !== void 0)
      t.integrity = integrity;
    return t;
  }
  if (LOCAL_TARBALL.test(res)) {
    len(3);
    let t = { name, version: res, source: "file", resolved: `file:${res}`, meta: checkMeta(raw[1], bad) }, integrity = integrityOf(raw[2], bad);
    if (integrity !== void 0)
      t.integrity = integrity;
    return t;
  }
  if (!SEMVER2.test(res))
    throw bad(`has a resolution Bun does not read as written: ${quoteClip(res)}`);
  len(4);
  let slot = raw[1];
  if (typeof slot !== "string" || slot !== "" && !slot.startsWith("http://") && !slot.startsWith("https://"))
    throw bad('has a registry slot Bun cannot download from (expected "" or an http(s) URL)');
  if (!NO_CONTROL.test(slot) || slot.includes(" "))
    throw bad('has a registry slot Bun cannot download from (expected "" or an http(s) URL)');
  let meta = checkMeta(raw[2], bad), t = { name, version: res, source: "registry", meta }, integrity = integrityOf(raw[3], bad);
  if (integrity !== void 0)
    t.integrity = integrity;
  if (slot !== "") {
    if (t.resolved = slot, !registryLayout2(slot, name, res))
      t.source = "tarball";
  }
  return t;
}
async function refinePatches(pkgs, read, lockfilePath) {
  let dir = path3.posix.dirname(lockfilePath), at = (rel) => dir === "." ? rel : `${dir}/${rel}`, where = at("package.json"), text = await read(where);
  if (text === void 0)
    return pkgs;
  let doc;
  try {
    doc = parseJsonc(text);
  } catch (e) {
    if (e instanceof LockfileError)
      throw new LockfileError(`${where}: ${e.message}`);
    throw e;
  }
  let pd = isObj4(doc) ? doc.patchedDependencies : void 0;
  if (pd === void 0)
    return pkgs;
  if (!isObj4(pd))
    throw new LockfileError(`${where}: invalid "patchedDependencies"`);
  let patches = /* @__PURE__ */ new Map;
  for (let [key, file] of Object.entries(pd)) {
    let at1 = key.indexOf("@", 1), name = at1 < 0 ? key : key.slice(0, at1);
    if (typeof file !== "string" || file === "" || !isValidPackageName(name))
      throw new LockfileError(`${where}: invalid "patchedDependencies" entry ${quoteClip(key)}`);
    let patch;
    try {
      patch = await read(at(file));
    } catch (e) {
      if (!(e instanceof UsageError))
        throw e;
    }
    if (patch === void 0)
      throw new LockfileError(`${where}: patch file ${quoteClip(file)} cannot be read from the repository`);
    if (patch.includes("�"))
      throw new LockfileError(`${where}: patch file ${quoteClip(file)} has U+FFFD (invalid UTF-8)`);
    let list = patches.get(name) ?? [];
    list.push({ file, hash: sha256Hex(patch) }), patches.set(name, list);
  }
  return pkgs.map((p) => {
    let list = patches.get(p.name);
    if (list === void 0 || p.source === "workspace")
      return p;
    let out = {
      ...p,
      source: "file",
      hasInstallScript: "unknown",
      contentId: `patch:${list.length === 1 ? list[0].hash : sha256Hex(list.map((x) => x.hash).sort().join(`
`))}`,
      registryNote: `patched at install by ${list.map((x) => quoteClip(x.file)).join(", ")} (package.json#patchedDependencies)`
    };
    if (!hasSri(p.integrity))
      out.unpinnable = "patched, and no SRI integrity in the lockfile pins the bytes the patch applies to";
    return out;
  });
}

// src/lockfiles/npm-hosted-git.ts
var HOSTS = {
  github: {
    protocols: ["git:", "http:", "git+ssh:", "git+https:", "ssh:", "https:"],
    extract(url) {
      let parts = url.pathname.split("/", 5), user = parts[1], project = parts[2], type = parts[3], committish = parts[4];
      if (type && type !== "tree")
        return;
      if (!type)
        committish = url.hash.slice(1);
      if (project && project.endsWith(".git"))
        project = project.slice(0, -4);
      if (!user || !project)
        return;
      return { user, project, committish };
    }
  },
  bitbucket: {
    protocols: ["git+ssh:", "git+https:", "ssh:", "https:"],
    extract(url) {
      let parts = url.pathname.split("/", 4), user = parts[1], project = parts[2];
      if (parts[3] === "get")
        return;
      if (project && project.endsWith(".git"))
        project = project.slice(0, -4);
      if (!user || !project)
        return;
      return { user, project, committish: url.hash.slice(1) };
    }
  },
  gitlab: {
    protocols: ["git+ssh:", "git+https:", "ssh:", "https:"],
    extract(url) {
      let path = url.pathname.slice(1);
      if (path.includes("/-/") || path.includes("/archive.tar.gz"))
        return;
      let segments = path.split("/"), project = segments.pop();
      if (project.endsWith(".git"))
        project = project.slice(0, -4);
      let user = segments.join("/");
      if (!user || !project)
        return;
      return { user, project, committish: url.hash.slice(1) };
    }
  },
  gist: {
    protocols: ["git:", "git+ssh:", "git+https:", "ssh:", "https:"],
    extract(url) {
      let parts = url.pathname.split("/", 4), user = parts[1], project = parts[2];
      if (parts[3] === "raw")
        return;
      if (!project) {
        if (!user)
          return;
        project = user, user = null;
      }
      if (project.endsWith(".git"))
        project = project.slice(0, -4);
      return { user, project, committish: url.hash.slice(1) };
    }
  },
  sourcehut: {
    protocols: ["git+ssh:", "https:"],
    extract(url) {
      let parts = url.pathname.split("/", 4), user = parts[1], project = parts[2];
      if (parts[3] === "archive")
        return;
      if (project && project.endsWith(".git"))
        project = project.slice(0, -4);
      if (!user || !project)
        return;
      return { user, project, committish: url.hash.slice(1) };
    }
  }
}, BY_DOMAIN = /* @__PURE__ */ new Map([
  ["github.com", "github"],
  ["bitbucket.org", "bitbucket"],
  ["gitlab.com", "gitlab"],
  ["gist.github.com", "gist"],
  ["git.sr.ht", "sourcehut"]
]), BY_SHORTCUT = new Map([...BY_DOMAIN.values()].map((h) => [`${h}:`, h])), PROTOCOLS = /* @__PURE__ */ new Set(["git+ssh:", "ssh:", "git+https:", "git:", "http:", "https:", "git+http:", ...BY_SHORTCUT.keys()]), safeUrl = (u) => {
  try {
    return new URL(u);
  } catch {
    return;
  }
}, lastIndexOfBefore = (str, char, beforeChar) => {
  let start = str.indexOf(beforeChar);
  return str.lastIndexOf(char, start > -1 ? start : 1 / 0);
};
function correctProtocol(arg) {
  let firstColon = arg.indexOf(":");
  if (PROTOCOLS.has(arg.slice(0, firstColon + 1)))
    return arg;
  let firstAt = arg.indexOf("@");
  if (firstAt > -1)
    return firstAt > firstColon ? `git+ssh://${arg}` : arg;
  if (arg.indexOf("//") === firstColon + 1)
    return arg;
  return `${arg.slice(0, firstColon + 1)}//${arg.slice(firstColon + 1)}`;
}
function correctUrl(giturl) {
  let firstAt = lastIndexOfBefore(giturl, "@", "#"), lastColonBeforeHash = lastIndexOfBefore(giturl, ":", "#"), u = giturl;
  if (lastColonBeforeHash > firstAt)
    u = `${u.slice(0, lastColonBeforeHash)}/${u.slice(lastColonBeforeHash + 1)}`;
  if (lastIndexOfBefore(u, ":", "#") === -1 && u.indexOf("//") === -1)
    u = `git+ssh://${u}`;
  return u;
}
function parseGitUrl(giturl, withProtocols) {
  let withProtocol = withProtocols ? correctProtocol(giturl) : giturl;
  return safeUrl(withProtocol) ?? safeUrl(correctUrl(withProtocol));
}
var npmParseUrl = (giturl) => parseGitUrl(giturl, !1);
function isGitHubShorthand(arg) {
  let firstHash = arg.indexOf("#"), firstSlash = arg.indexOf("/"), secondSlash = arg.indexOf("/", firstSlash + 1), firstColon = arg.indexOf(":"), firstSpace = /\s/.exec(arg), firstAt = arg.indexOf("@"), spaceOnlyAfterHash = !firstSpace || firstHash > -1 && firstSpace.index > firstHash, atOnlyAfterHash = firstAt === -1 || firstHash > -1 && firstAt > firstHash, colonOnlyAfterHash = firstColon === -1 || firstHash > -1 && firstColon > firstHash, secondSlashOnlyAfterHash = secondSlash === -1 || firstHash > -1 && secondSlash > firstHash, hasSlash = firstSlash > 0, doesNotEndWithSlash = firstHash > -1 ? arg[firstHash - 1] !== "/" : !arg.endsWith("/"), doesNotStartWithDot = !arg.startsWith(".");
  return spaceOnlyAfterHash && hasSlash && doesNotEndWithSlash && doesNotStartWithDot && atOnlyAfterHash && colonOnlyAfterHash && secondSlashOnlyAfterHash;
}
var NPM_THROWS = "throws";
function hostedGitOf(giturl) {
  if (giturl === "")
    return;
  let parsed = parseGitUrl(isGitHubShorthand(giturl) ? `github:${giturl}` : giturl, !0);
  if (parsed === void 0)
    return;
  let shortcut = BY_SHORTCUT.get(parsed.protocol), hostname = parsed.hostname.startsWith("www.") ? parsed.hostname.slice(4) : parsed.hostname, host = shortcut ?? BY_DOMAIN.get(hostname);
  if (host === void 0)
    return hostname in Object.prototype ? NPM_THROWS : void 0;
  try {
    if (shortcut !== void 0) {
      let pathname = parsed.pathname.startsWith("/") ? parsed.pathname.slice(1) : parsed.pathname, firstAt = pathname.indexOf("@");
      if (firstAt > -1)
        pathname = pathname.slice(firstAt + 1);
      let lastSlash = pathname.lastIndexOf("/");
      if (lastSlash > -1)
        decodeURIComponent(pathname.slice(0, lastSlash)), decodeURIComponent(pathname.slice(lastSlash + 1));
      else
        decodeURIComponent(pathname);
      return { host, committish: parsed.hash ? decodeURIComponent(parsed.hash.slice(1)) : "" };
    }
    let info = HOSTS[host];
    if (!info.protocols.includes(parsed.protocol))
      return;
    let segments = info.extract(parsed);
    if (segments === void 0)
      return;
    if (segments.user)
      decodeURIComponent(segments.user);
    return decodeURIComponent(String(segments.project)), { host, committish: decodeURIComponent(String(segments.committish)) };
  } catch (e) {
    if (e instanceof URIError)
      return;
    throw e;
  }
}
var FILE_SPEC = /^(?:[.]|~[/]|[/\\]|[a-zA-Z]:)/;
function npmHostedGit(resolved) {
  let lower = resolved.toLowerCase();
  if (lower.startsWith("file:") || lower.startsWith("npm:") || FILE_SPEC.test(resolved))
    return;
  return hostedGitOf(resolved);
}

// src/lockfiles/npm.ts
var NM = "node_modules/", GIT_PREFIXES = ["git+", "git:", "github:", "gitlab:", "bitbucket:", "gist:", "sourcehut:"];
function nameFromKey(key) {
  let i = key.lastIndexOf(NM);
  return i >= 0 ? key.slice(i + NM.length) : key.slice(key.lastIndexOf("/") + 1);
}
var HEX40 = /^[0-9a-f]{40}$/i, whatwgParses = (u) => {
  try {
    return new URL(u), !0;
  } catch {
    return !1;
  }
};
function classify(resolved) {
  if (resolved.startsWith("file:"))
    return { source: "file" };
  let hosted = npmHostedGit(resolved);
  if (hosted === NPM_THROWS)
    return { source: "tarball" };
  if (hosted !== void 0)
    return HEX40.test(hosted.committish) ? { source: "git", commit: hosted.committish.toLowerCase() } : { source: "git" };
  let lower = resolved.toLowerCase();
  if (GIT_PREFIXES.some((p) => lower.startsWith(p))) {
    let h = resolved.lastIndexOf("#"), c = h >= 0 ? resolved.slice(h + 1) : "";
    return HEX40.test(c) ? { source: "git", commit: c.toLowerCase() } : { source: "git" };
  }
  if (/^https?:\/\//i.test(resolved)) {
    let p = resolved, cut = p.search(/[?#]/);
    if (cut >= 0)
      p = p.slice(0, cut);
    return { source: p.includes("/-/") && p.endsWith(".tgz") && whatwgParses(resolved) ? "registry" : "tarball" };
  }
  return;
}
var isObj5 = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function bundleParentIntegrity(key, pkgs, where) {
  let end = key.lastIndexOf("/" + NM);
  while (end > 0) {
    let anc = pkgs[key.slice(0, end)];
    if (isObj5(anc) && anc.inBundle !== !0)
      return typeof anc.integrity === "string" ? anc.integrity : void 0;
    end = key.lastIndexOf("/" + NM, end - 1);
  }
  throw new LockfileError(`${where}: bundled entry ${quoteClip(key)} has no non-bundled ancestor`);
}
var npmAdapter = {
  pm: "npm",
  filenames: ["package-lock.json", "npm-shrinkwrap.json"],
  parse(content, lockfilePath) {
    let doc;
    try {
      doc = JSON.parse(content.charCodeAt(0) === 65279 ? content.slice(1) : content);
    } catch {
      throw new LockfileError(`${lockfilePath}: invalid JSON`);
    }
    if (!isObj5(doc))
      throw new LockfileError(`${lockfilePath}: not a lockfile object`);
    let lv = doc.lockfileVersion;
    if (lv === 1)
      throw new LockfileError(`${lockfilePath}: lockfileVersion 1 is not supported; regenerate with npm >=7`);
    if (doc.packages === void 0) {
      if (typeof lv === "number" && lv >= 2)
        throw new LockfileError(`${lockfilePath}: lockfileVersion ${lv} has no "packages" map`);
      throw new LockfileError(`${lockfilePath}: no "packages" map; regenerate with npm >=7`);
    }
    if (!isObj5(doc.packages))
      throw new LockfileError(`${lockfilePath}: "packages" is not an object`);
    let pkgs = doc.packages, lines = /* @__PURE__ */ new Map;
    try {
      lines = objectKeyLines(content);
    } catch {}
    let out = [];
    for (let [key, raw] of Object.entries(pkgs)) {
      if (key === "")
        continue;
      let bad = (what) => new LockfileError(`${lockfilePath}: entry ${quoteClip(key)} ${what}`);
      if (!isObj5(raw))
        throw bad("is malformed");
      let e = raw, optStr = (f) => {
        let v = e[f];
        if (v === void 0)
          return;
        if (typeof v !== "string")
          throw bad(`has invalid "${f}"`);
        return v;
      }, optBool = (f) => {
        let v = e[f];
        if (v === void 0)
          return !1;
        if (typeof v !== "boolean")
          throw bad(`has invalid "${f}"`);
        return v;
      }, isLink = optBool("link"), inBundle = optBool("inBundle"), hasInstallScript = optBool("hasInstallScript"), version = optStr("version"), resolved = optStr("resolved"), integrity = optStr("integrity"), nameField = optStr("name");
      if (!isLink && version === void 0)
        throw bad("has no version");
      let name = nameField ?? nameFromKey(key);
      if (name === "")
        throw bad("has an empty name");
      let source, commit, outResolved = resolved, outIntegrity = integrity;
      if (isLink)
        source = "link";
      else if (inBundle) {
        if (!hasInstallScript)
          continue;
        source = "tarball", outResolved = void 0, outIntegrity = bundleParentIntegrity(key, pkgs, lockfilePath);
      } else {
        let c = resolved === void 0 ? void 0 : classify(resolved);
        if (!key.includes(NM))
          if (c && c.source !== "file")
            ({ source, commit } = c);
          else
            source = "workspace";
        else if (c)
          ({ source, commit } = c);
        else
          source = resolved === void 0 ? "registry" : "tarball";
      }
      if (source !== "workspace" && source !== "link" && !isValidPackageName(name))
        throw bad("has an invalid package name");
      let pkg = {
        name,
        version: version ?? "",
        source,
        hasInstallScript,
        lockfile: lockfilePath
      };
      if (outResolved !== void 0)
        pkg.resolved = outResolved;
      if (outIntegrity !== void 0)
        pkg.integrity = outIntegrity;
      if (commit !== void 0)
        pkg.commit = commit;
      let line = lines.get(key);
      if (line !== void 0)
        pkg.line = line;
      out.push(pkg);
    }
    return out;
  }
};

// src/lockfiles/pnpm.ts
var GIT_TYPE = "git", HEX402 = /^[0-9a-f]{40}$/i, CODELOAD = /^https:\/\/codeload\.github\.com\/[^/]+\/[^/]+\/tar\.gz\/([0-9a-f]{40})$/i, gitHostedPrefix = (u) => (u.startsWith("https://codeload.github.com/") || u.startsWith("https://bitbucket.org/") || u.startsWith("https://gitlab.com/")) && u.includes("tar.gz");
function pnpmGitHosted(tarball) {
  if (gitHostedPrefix(tarball))
    return !0;
  try {
    return gitHostedPrefix(new URL(tarball).toString());
  } catch {
    return !1;
  }
}
function splitKey(key) {
  let at = key.indexOf("@", 1);
  if (at < 0)
    return;
  let name = key.slice(0, at), rest = key.slice(at + 1);
  if (name === "" || rest === "" || !isValidPackageName(name))
    return;
  if (name.startsWith("@")) {
    let slash = name.indexOf("/");
    if (slash < 2 || slash === name.length - 1)
      return;
  }
  return { name, rest };
}
var stripPeers = (k) => {
  let p = k.indexOf("(");
  return p < 0 ? k : k.slice(0, p);
};
function registryLayout3(url, name, version) {
  let path;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    return !1;
  }
  let base = name.slice(name.lastIndexOf("/") + 1);
  return path.endsWith(`/${name}/-/${base}-${version}.tgz`);
}
function parseYaml(content, path) {
  try {
    return parseStrictYaml(content);
  } catch (e) {
    if (e instanceof StrictYamlError)
      throw new LockfileError(`${path}: ${e.message}`);
    throw e;
  }
}
var pnpmAdapter = {
  pm: "pnpm",
  filenames: ["pnpm-lock.yaml"],
  parse(content, lockfilePath) {
    let doc = parseYaml(content, lockfilePath);
    if (!isObj3(doc))
      throw new LockfileError(`${lockfilePath}: not a lockfile object`);
    let lv = doc.lockfileVersion, lvText = typeof lv === "string" || typeof lv === "number" ? String(lv) : void 0;
    if (lvText === void 0 || !/^\d+(\.\d+)?$/.test(lvText))
      throw new LockfileError(`${lockfilePath}: missing or invalid lockfileVersion ${quoteClip(String(lv))}`);
    if (Number.parseFloat(lvText) < 9)
      throw new LockfileError(`${lockfilePath}: lockfileVersion ${quoteClip(lvText)} is not supported; regenerate with pnpm >=9`);
    let section = (name) => {
      let v = doc[name];
      if (v === void 0 || v === null)
        return {};
      if (!isObj3(v))
        throw new LockfileError(`${lockfilePath}: ${quoteClip(name)} is not an object`);
      return v;
    }, pkgs = section("packages"), snaps = section("snapshots"), importers = section("importers"), pkgLines = /* @__PURE__ */ new Map;
    try {
      pkgLines = yamlSectionKeyLines(content, "packages");
    } catch {}
    let entry = (key, raw, what) => {
      if (raw === null)
        return {};
      if (!isObj3(raw))
        throw new LockfileError(`${lockfilePath}: ${what} ${quoteClip(key)} is malformed`);
      return raw;
    }, reqBuild = (key, e) => {
      let v = e.requiresBuild;
      if (v === void 0)
        return !1;
      if (typeof v !== "boolean")
        throw new LockfileError(`${lockfilePath}: entry ${quoteClip(key)} has invalid "requiresBuild"`);
      return v;
    }, snapBuild = /* @__PURE__ */ new Map;
    for (let [skey, sraw] of Object.entries(snaps)) {
      let base = stripPeers(skey);
      if (!Object.hasOwn(pkgs, base))
        throw new LockfileError(`${lockfilePath}: snapshot ${quoteClip(skey)} has no matching "packages" entry`);
      let rb = reqBuild(skey, entry(skey, sraw, "snapshot"));
      snapBuild.set(base, (snapBuild.get(base) ?? !1) || rb);
    }
    let out = [], seen = /* @__PURE__ */ new Map;
    for (let [key, raw] of Object.entries(pkgs)) {
      let bad = (what) => new LockfileError(`${lockfilePath}: entry ${quoteClip(key)} ${what}`), e = entry(key, raw, "entry"), sk = splitKey(key);
      if (sk === void 0)
        throw bad("has no valid name@version key");
      let str = (o, f) => {
        let v = o[f];
        if (v === void 0)
          return;
        if (typeof v !== "string" || v === "")
          throw bad(`has invalid "${f}"`);
        return v;
      }, versionField = str(e, "version"), build = reqBuild(key, e) || (snapBuild.get(key) ?? !1), res = e.resolution;
      if (!isObj3(res))
        throw bad('has no valid "resolution"');
      let integrity = str(res, "integrity"), tarball = str(res, "tarball"), type = str(res, "type"), commitF = str(res, "commit"), repo = str(res, "repo"), directory = str(res, "directory"), version = versionField ?? sk.rest, isUrlKey = /^(https?:|git\+|git:|file:|link:)/i.test(sk.rest), orphan = (f) => bad(`has "${f}" without a matching resolution type`), r;
      if (type === GIT_TYPE) {
        if (repo === void 0 || commitF === void 0)
          throw bad('has git resolution without "repo" and "commit"');
        if (directory !== void 0)
          throw orphan("directory");
        if (r = { source: "git", resolved: repo }, HEX402.test(commitF))
          r.commit = commitF.toLowerCase();
      } else if (type === "directory") {
        if (directory === void 0)
          throw bad('has directory resolution without "directory"');
        if (commitF !== void 0)
          throw orphan("commit");
        if (repo !== void 0)
          throw orphan("repo");
        r = { source: "file", resolved: directory };
      } else if (type === "variations")
        r = { source: "tarball" };
      else if (type !== void 0)
        throw bad(`has unsupported resolution type ${quoteClip(type)}`);
      else {
        if (commitF !== void 0)
          throw orphan("commit");
        if (repo !== void 0)
          throw orphan("repo");
        if (directory !== void 0)
          throw orphan("directory");
        if (tarball !== void 0) {
          let cl = CODELOAD.exec(tarball);
          if (cl)
            r = { source: "git", resolved: tarball, commit: cl[1].toLowerCase() };
          else if (tarball.startsWith("file:"))
            r = { source: "file", resolved: tarball };
          else if (/^https?:\/\//i.test(tarball))
            r = { source: !isUrlKey && !pnpmGitHosted(tarball) && registryLayout3(tarball, sk.name, version) ? "registry" : "tarball", resolved: tarball };
          else
            throw bad('has an unsupported "tarball" URL');
        } else if (integrity !== void 0)
          r = { source: "registry" };
        else
          throw bad('has no usable "resolution"');
        if (integrity !== void 0)
          r.integrity = integrity;
      }
      let dedupe = [sk.name, version, r.source, r.resolved ?? "", r.integrity ?? "", r.commit ?? ""].join("\x00"), prior = seen.get(dedupe);
      if (prior !== void 0) {
        if (build)
          prior.hasInstallScript = !0;
        continue;
      }
      let pkg = {
        name: sk.name,
        version,
        source: r.source,
        hasInstallScript: build ? !0 : "unknown",
        lockfile: lockfilePath
      };
      if (r.resolved !== void 0)
        pkg.resolved = r.resolved;
      if (r.integrity !== void 0)
        pkg.integrity = r.integrity;
      if (r.commit !== void 0)
        pkg.commit = r.commit;
      let line = pkgLines.get(key);
      if (line !== void 0)
        pkg.line = line;
      seen.set(dedupe, pkg), out.push(pkg);
    }
    let links = /* @__PURE__ */ new Set;
    for (let [ipath, iraw] of Object.entries(importers)) {
      let imp = entry(ipath, iraw, "importer");
      for (let group of ["dependencies", "devDependencies", "optionalDependencies"]) {
        let g = imp[group];
        if (g === void 0 || g === null)
          continue;
        if (!isObj3(g))
          throw new LockfileError(`${lockfilePath}: importer ${quoteClip(ipath)} has invalid "${group}"`);
        for (let [dname, draw] of Object.entries(g)) {
          if (!isObj3(draw) || typeof draw.version !== "string" || !isValidPackageName(dname))
            throw new LockfileError(`${lockfilePath}: dependency ${quoteClip(dname)} in importer ${quoteClip(ipath)} is malformed`);
          let v = draw.version;
          if (!v.startsWith("link:"))
            continue;
          let target = v.slice(5), id = `${dname}\x00${target}`;
          if (links.has(id))
            continue;
          links.add(id), out.push({
            name: dname,
            version: "",
            source: "link",
            resolved: target,
            hasInstallScript: !1,
            lockfile: lockfilePath
          });
        }
      }
    }
    return out;
  }
};

// src/lockfiles/yarn-berry.ts
import { createHash as createHash3 } from "node:crypto";
var LEGACY_V1 = /^(#.*(\r?\n))*?#\s+yarn\s+lockfile\s+v1\r?\n/i, ENTRY_FIELDS = /* @__PURE__ */ new Set([
  "version",
  "resolution",
  "dependencies",
  "peerDependencies",
  "dependenciesMeta",
  "peerDependenciesMeta",
  "bin",
  "checksum",
  "languageName",
  "linkType",
  "conditions"
]), DESCRIPTOR = /^(?:@([^/]+?)\/)?([^@/]+?)(?:@(.+))?$/, STRICT_LOCATOR = /^(?:@([^/]+?)\/)?([^@/]+?)(?:@(.+))$/, NUM3 = "(?:0|[1-9][0-9]{0,14})", PRE_ID3 = `(?:${NUM3}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`, SEMVER3 = new RegExp(`^${NUM3}\\.${NUM3}\\.${NUM3}(?:-${PRE_ID3}(?:\\.${PRE_ID3})*)?$`), PATH_RANGE = /^(?:[a-zA-Z]:[\\/]|\.{0,2}\/)/, GIT_URL_LINEAR = [
  /^ssh:/,
  /^git(?:\+[^:]+)?:/,
  /^(?:github:|https:\/\/github\.com\/)?(?!\.{1,2}\/)([a-zA-Z._0-9-]+)\/(?!\.{1,2}(?:#|$))([a-zA-Z._0-9-]+?)(?:\.git)?(?:#.*)?$/,
  /^https:\/\/github\.com\/(?!\.{1,2}\/)([a-zA-Z0-9._-]+)\/(?!\.{1,2}(?:#|$))([a-zA-Z0-9._-]+?)\/tarball\/(.+)?$/
], HTTP_GIT_PREFIX = /^(?:git\+)?https?:/, LINE_TERMINATOR = /[\n\r\u2028\u2029]/, TAG = /^(?!v)[a-z0-9._-]+$/i, QS_VALUE = /^(?:[A-Za-z0-9\-_.!~*'()]|%[0-9A-Fa-f]{2})+$/, COMMIT_FRAGMENT = /^commit=([0-9a-f]{40})$/, MAX_PATCH_DEPTH = 3;
function gitPathForm(s, prefixLen) {
  let hash = s.indexOf("#", prefixLen);
  if (hash >= 0 && LINE_TERMINATOR.test(s.slice(hash + 1)))
    return !1;
  let p = hash < 0 ? s.slice(prefixLen) : s.slice(prefixLen, hash);
  if (!p.endsWith(".git"))
    return !1;
  let q = p.slice(0, -4);
  return q.length >= 3 && q.slice(1, -1).includes("/");
}
function berryIsGitUrl(s) {
  if (GIT_URL_LINEAR.some((r) => r.test(s)))
    return !0;
  let http = HTTP_GIT_PREFIX.exec(s);
  if (http !== null && gitPathForm(s, http[0].length))
    return !0;
  return s.startsWith("git@") && gitPathForm(s, 4);
}
var isGitUrl = berryIsGitUrl;
function splitKey2(key) {
  let parts = key.split(",");
  return parts.map((p, i) => {
    let a = 0, b = p.length;
    if (i > 0)
      while (a < b && p[a] === " ")
        a++;
    if (i < parts.length - 1)
      while (b > a && p[b - 1] === " ")
        b--;
    return p.slice(a, b);
  });
}
function isHttpTarball(s) {
  let u;
  try {
    u = new URL(s);
  } catch {
    return !1;
  }
  return (u.protocol === "http:" || u.protocol === "https:") && /(\.tar\.gz|\.tgz|\/[^.]+)$/.test(u.pathname);
}
function normalizeRepoUrl(url) {
  return url.replace(/^git\+https:/, "https:").replace(/^(?:github:|https:\/\/github\.com\/|git:\/\/github\.com\/)?(?!\.{1,2}\/)([a-zA-Z0-9._-]+)\/(?!\.{1,2}(?:#|$))([a-zA-Z0-9._-]+?)(?:\.git)?(#.*)?$/, "https://github.com/$1/$2.git$3").replace(/^https:\/\/github\.com\/(?!\.{1,2}\/)([a-zA-Z0-9._-]+)\/(?!\.{1,2}(?:#|$))([a-zA-Z0-9._-]+?)\/tarball\/(.+)?$/, "https://github.com/$1/$2.git#$3");
}
var SOFT = /* @__PURE__ */ new Set(["workspace", "link", "portal"]);
function berryLocatorKind(ref) {
  if (ref.startsWith("workspace:"))
    return "workspace";
  if (ref.startsWith("exec:"))
    return "exec";
  if (ref.startsWith("file:"))
    return "file";
  if (isGitUrl(ref))
    return "git";
  if (isHttpTarball(ref))
    return "http";
  if (ref.startsWith("link:"))
    return "link";
  if (ref.startsWith("portal:"))
    return "portal";
  if (ref.startsWith("npm:"))
    return "npm";
  if (ref.startsWith("patch:"))
    return "patch";
  return;
}
function npmReference(ref) {
  let rest = ref.slice(4), sep = rest.indexOf("::");
  if (sep < 0)
    return SEMVER3.test(rest) ? { version: rest } : void 0;
  let version = rest.slice(0, sep), params = rest.slice(sep + 2);
  if (!SEMVER3.test(version) || !params.startsWith("__archiveUrl="))
    return;
  let raw = params.slice(13);
  if (!QS_VALUE.test(raw))
    return;
  let url;
  try {
    url = decodeURIComponent(raw);
  } catch {
    return;
  }
  if (!/^https?:\/\/[^/?#]/.test(url))
    return;
  return { version, archiveUrl: url };
}
function berryDescriptorKinds(ident, range, depth = 0) {
  if (range.startsWith("virtual:") || range.startsWith("jsr:"))
    return;
  if (range.startsWith("workspace:"))
    return { ident, families: ["workspace"] };
  if (range.startsWith("exec:"))
    return { ident, families: ["exec"] };
  if (PATH_RANGE.test(range) || range.startsWith("file:"))
    return { ident, families: ["file"] };
  if (isGitUrl(range))
    return { ident, families: ["git"] };
  if (isHttpTarball(range))
    return { ident, families: ["http"] };
  if (range.startsWith("link:"))
    return { ident, families: ["link"] };
  if (range.startsWith("portal:"))
    return { ident, families: ["portal"] };
  if (range.startsWith("npm:")) {
    let inner = range.slice(4), m = STRICT_LOCATOR.exec(inner);
    if (m !== null) {
      let innerIdent = identOf(m);
      if (depth > 0 || innerIdent === void 0)
        return;
      let r = berryDescriptorKinds(innerIdent, normalizeRange(m[3]), depth + 1);
      return r === void 0 ? void 0 : { ...r, remap: !0 };
    }
    if (SURE_RANGE.test(inner) || TAG.test(inner))
      return { ident, families: ["npm", "workspace"] };
    return;
  }
  if (range.startsWith("patch:"))
    return { ident, families: ["patch"] };
  return;
}
var XC = "[xX*]", PRE = `(?:-${PRE_ID3}(?:\\.${PRE_ID3})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?`, PARTIAL = `v?(?:${NUM3}(?:\\.(?:${NUM3}(?:\\.(?:${NUM3}${PRE}|${XC}))?|${XC}(?:\\.${XC})?))?|${XC}(?:\\.${XC}(?:\\.${XC})?)?)`, COMPARATOR = `(?:(?:[<>]=?|=|~>?|\\^) *)?${PARTIAL}`, SET = `(?:${PARTIAL} +- +${PARTIAL}|${COMPARATOR}(?: +${COMPARATOR})*)`, SURE_RANGE = new RegExp(`^(?:${SET}(?: *\\|\\| *${SET})*)?$`);
function normalizeRange(range) {
  return !range.includes(":") && (SURE_RANGE.test(range) || TAG.test(range)) ? `npm:${range}` : range;
}
function identOf(m) {
  let name = m[1] !== void 0 ? `@${m[1]}/${m[2]}` : m[2];
  return isValidPackageName(name) ? name : void 0;
}
function registryLayout4(url, name, version) {
  let p;
  try {
    p = decodeURIComponent(new URL(url).pathname);
  } catch {
    return !1;
  }
  let base = name.slice(name.lastIndexOf("/") + 1);
  return p.endsWith(`/${name}/-/${base}-${version}.tgz`);
}
function gitCommit(ref) {
  if (ref.includes("/tarball/"))
    return;
  let norm = normalizeRepoUrl(ref), hash = norm.indexOf("#");
  if (hash < 0)
    return;
  return COMMIT_FRAGMENT.exec(norm.slice(hash + 1))?.[1];
}
function parseYaml2(content, path) {
  try {
    return parseStrictYaml(content, { failsafe: !0, yarnSubset: !0 });
  } catch (e) {
    if (e instanceof StrictYamlError)
      throw new LockfileError(`${path}: ${e.message}`);
    throw e;
  }
}
function looksBerry(content) {
  let text = content.charCodeAt(0) === 65279 ? content.slice(1) : content;
  if (LEGACY_V1.test(content) || LEGACY_V1.test(text))
    return !1;
  return /^(?:__metadata|"__metadata"|'__metadata')[ \t]*:|^\? "?__metadata/m.test(text);
}
var yarnBerryAdapter = {
  pm: "yarn-berry",
  filenames: ["yarn.lock"],
  accepts: looksBerry,
  parse(content, lockfilePath) {
    let text = content.charCodeAt(0) === 65279 ? content.slice(1) : content;
    if (LEGACY_V1.test(content) || LEGACY_V1.test(text))
      throw new LockfileError(`${lockfilePath}: has a "# yarn lockfile v1" header, which Yarn Berry reads with its legacy parser`);
    let doc = parseYaml2(content, lockfilePath);
    if (!isObj3(doc))
      throw new LockfileError(`${lockfilePath}: not a lockfile mapping`);
    let meta = doc.__metadata;
    if (!isObj3(meta))
      throw new LockfileError(`${lockfilePath}: missing or invalid "__metadata"`);
    for (let k of Object.keys(meta))
      if (k !== "version" && k !== "cacheKey")
        throw new LockfileError(`${lockfilePath}: "__metadata" has unknown field ${quoteClip(k)}`);
    let lv = meta.version;
    if (typeof lv !== "string" || !/^[1-9][0-9]{0,2}$/.test(lv))
      throw new LockfileError(`${lockfilePath}: "__metadata" has invalid "version"`);
    let ck = meta.cacheKey;
    if (ck !== void 0 && (typeof ck !== "string" || ck === ""))
      throw new LockfileError(`${lockfilePath}: "__metadata" has invalid "cacheKey"`);
    let legacyKeys = Number(lv) <= 6, lines = /* @__PURE__ */ new Map;
    try {
      lines = yamlTopKeyLines(content);
    } catch {}
    let out = [], seenDescriptors = /* @__PURE__ */ new Set, seenLocators = /* @__PURE__ */ new Set, bases = [];
    for (let [key, raw] of Object.entries(doc)) {
      if (key === "__metadata")
        continue;
      let bad = (what) => new LockfileError(`${lockfilePath}: entry ${quoteClip(key)} ${what}`);
      if (!isObj3(raw))
        throw bad("is not a mapping");
      for (let f of Object.keys(raw))
        if (!ENTRY_FIELDS.has(f))
          throw bad(`has unknown field ${quoteClip(f)}`);
      let str = (f, required) => {
        let v = raw[f];
        if (v === void 0 && !required)
          return;
        if (typeof v !== "string" || v === "")
          throw bad(`has ${v === void 0 ? "no" : "invalid"} "${f}"`);
        return v;
      }, strMap = (f, nested) => {
        let v = raw[f];
        if (v === void 0)
          return;
        if (!isObj3(v))
          throw bad(`has invalid "${f}"`);
        for (let x of Object.values(v))
          if (nested ? !isObj3(x) || Object.values(x).some((y) => typeof y !== "string") : typeof x !== "string" || x === "")
            throw bad(`has invalid "${f}"`);
      }, resolution = str("resolution", !0), version = str("version", !0), checksum = str("checksum", !1);
      str("languageName", !1), str("conditions", !1);
      let linkType = str("linkType", !0);
      if (linkType !== "hard" && linkType !== "soft")
        throw bad('has invalid "linkType"');
      strMap("dependencies", !1), strMap("peerDependencies", !1), strMap("bin", !1), strMap("dependenciesMeta", !0), strMap("peerDependenciesMeta", !0);
      let lm = STRICT_LOCATOR.exec(resolution), name = lm === null ? void 0 : identOf(lm);
      if (lm === null || name === void 0 || lm[3] === "unknown")
        throw bad(`has an invalid "resolution" ${quoteClip(resolution)}`);
      let ref = lm[3];
      if (seenLocators.has(resolution))
        throw bad('repeats the "resolution" of another entry');
      seenLocators.add(resolution);
      let family = berryLocatorKind(ref);
      if (family === void 0)
        throw bad(`has a "resolution" Yarn cannot fetch or scriptkitty cannot verify: ${quoteClip(resolution)}`);
      if (SOFT.has(family) !== (linkType === "soft"))
        throw bad(`has linkType ${quoteClip(linkType)}, which Yarn never writes for a ${family} resolution`);
      let descriptors = splitKey2(key);
      for (let d of descriptors) {
        let dm = DESCRIPTOR.exec(d), dIdent = dm === null ? void 0 : identOf(dm);
        if (dm === null || dIdent === void 0 || dm[3] === void 0 || dm[3] === "unknown")
          throw bad(`has an invalid descriptor ${quoteClip(d)}`);
        let range = legacyKeys ? normalizeRange(dm[3]) : dm[3], id = `${dIdent}@${range}`;
        if (seenDescriptors.has(id))
          throw bad(`repeats the descriptor ${quoteClip(d)}`);
        seenDescriptors.add(id);
        let want = berryDescriptorKinds(dIdent, range);
        if (want === void 0 || !want.families.includes(family) || want.ident !== name)
          throw bad(`maps descriptor ${quoteClip(d)} to ${quoteClip(resolution)}, which Yarn never resolves it to`);
        if (family === "http" && range !== ref)
          throw bad(`maps descriptor ${quoteClip(d)} to a different URL`);
      }
      let classified = classify2(name, ref, version, family, bad), pkg = {
        name,
        version: classified.version,
        source: classified.source,
        hasInstallScript: "unknown",
        lockfile: lockfilePath,
        berryLocator: resolution
      };
      if (family === "patch" && classified.builtin !== !0)
        pkg.resolved = resolution;
      else if (classified.resolved !== void 0)
        pkg.resolved = classified.resolved;
      if (classified.commit !== void 0)
        pkg.commit = classified.commit;
      if (checksum !== void 0)
        pkg.contentId = ck !== void 0 && !checksum.includes("/") ? `${ck}/${checksum}` : checksum;
      let line = lines.get(key);
      if (line !== void 0)
        pkg.line = line;
      out.push(pkg);
      for (let b of classified.bases)
        bases.push({ resolution: b.resolution, pkg: { ...b.pkg, lockfile: lockfilePath, berryLocator: b.resolution, ...line !== void 0 ? { line } : {} } });
    }
    let emitted = new Set(seenLocators);
    for (let b of bases) {
      if (emitted.has(b.resolution))
        continue;
      emitted.add(b.resolution), out.push(b.pkg);
    }
    return out;
  }
}, BUILTIN_PATCH = /^builtin<[^>]+>$/;
function classify2(name, ref, version, family, bad, depth = 0) {
  switch (family) {
    case "workspace":
      return { source: "workspace", version, resolved: ref, bases: [] };
    case "link":
    case "portal":
      return { source: "link", version, resolved: ref, bases: [] };
    case "file":
    case "exec":
      return { source: "file", version, resolved: ref, bases: [] };
    case "git": {
      let hash = ref.indexOf("#"), c = { source: "git", version, resolved: hash < 0 ? ref : ref.slice(0, hash), bases: [] }, commit = gitCommit(ref);
      if (commit !== void 0)
        c.commit = commit;
      return c;
    }
    case "http":
      return { source: "tarball", version, resolved: ref, bases: [] };
    case "npm": {
      let n = npmReference(ref);
      if (n === void 0)
        throw bad(`has an npm resolution Yarn would not fetch as written: ${quoteClip(ref)}`);
      if (n.version !== version)
        throw bad('has a "version" that differs from its npm resolution');
      if (n.archiveUrl === void 0)
        return { source: "registry", version: n.version, bases: [] };
      return { source: registryLayout4(n.archiveUrl, name, n.version) ? "registry" : "tarball", version: n.version, resolved: n.archiveUrl, bases: [] };
    }
    case "patch": {
      let body = ref.slice(6), end = body.search(/#|::/), source;
      try {
        source = decodeURIComponent(end < 0 ? body : body.slice(0, end));
      } catch {
        throw bad("has a patch resolution with an invalid source");
      }
      if (end < 0 || body[end] !== "#")
        throw bad("has a patch resolution without patch paths");
      let selEnd = body.indexOf("::", end + 1), selector;
      try {
        selector = decodeURIComponent(selEnd < 0 ? body.slice(end + 1) : body.slice(end + 1, selEnd));
      } catch {
        throw bad("has a patch resolution with invalid patch paths");
      }
      let builtin = selector.split("&").every((p) => BUILTIN_PATCH.test(p.slice(p.lastIndexOf("!") + 1))), sm = STRICT_LOCATOR.exec(source), sname = sm === null ? void 0 : identOf(sm);
      if (sm === null || sname === void 0 || sm[3] === "unknown" || depth >= MAX_PATCH_DEPTH)
        throw bad(`has a patch resolution with an unsupported source ${quoteClip(source)}`);
      let sref = sm[3], sfam = berryLocatorKind(sref);
      if (sfam === void 0 || SOFT.has(sfam))
        throw bad(`has a patch resolution with an unsupported source ${quoteClip(source)}`);
      let base = classify2(sname, sref, version, sfam, bad, depth + 1);
      if (builtin && sname === name && (sfam !== "patch" || base.builtin === !0))
        return { ...base, builtin: !0 };
      let basePkg = { name: sname, version: base.version, source: base.source, hasInstallScript: "unknown" };
      if (sfam === "patch" && base.builtin !== !0)
        basePkg.resolved = source;
      else if (base.resolved !== void 0)
        basePkg.resolved = base.resolved;
      if (base.commit !== void 0)
        basePkg.commit = base.commit;
      return { source: "file", version, bases: [{ resolution: source, pkg: basePkg }, ...base.bases] };
    }
  }
}
var RANGE = /^([^#:]*:)?((?:(?!::)[^#])*)(?:#((?:(?!::).)*))?(?:::(.*))?$/, SV_ID = "(?:0|[1-9]\\d*|\\d*[a-zA-Z-][a-zA-Z0-9-]*)", SV_FULL = new RegExp(`^v?(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(${SV_ID}(?:\\.${SV_ID})*))?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);
function semverValid(s) {
  if (s.length > 256)
    return null;
  let m = SV_FULL.exec(s.trim());
  if (m === null || [m[1], m[2], m[3]].some((n) => Number(n) > Number.MAX_SAFE_INTEGER))
    return null;
  return `${m[1]}.${m[2]}.${m[3]}${m[4] !== void 0 ? `-${m[4]}` : ""}`;
}
var sha512 = (t) => createHash3("sha512").update(t).digest("hex");
function parseRange(ref) {
  let r = RANGE.exec(ref);
  if (r === null)
    return;
  try {
    let source = r[3] !== void 0 ? decodeURIComponent(r[2]) : void 0;
    return { protocol: r[1], source, selector: decodeURIComponent(r[3] ?? r[2]) };
  } catch {
    return;
  }
}
function berrySlug(locator) {
  let m = STRICT_LOCATOR.exec(locator);
  if (m === null || m[3] === "unknown")
    return;
  let range = parseRange(m[3]);
  if (range === void 0)
    return;
  let proto = range.protocol !== void 0 ? range.protocol.replace(/:$/, "") : "exotic", version = semverValid(range.selector), human = version !== null ? `${proto}-${version}` : proto;
  return `${m[1] !== void 0 ? `@${m[1]}-${m[2]}` : m[2]}-${human}-${sha512(`${sha512(`${m[1] ?? ""}${m[2]}`)}${m[3]}`).slice(0, 10)}`;
}
function berryCacheSlugs(locator) {
  let out = [], loc = locator;
  for (let depth = 0;loc !== void 0 && depth <= MAX_PATCH_DEPTH + 1; depth++) {
    let slug = berrySlug(loc);
    if (slug === void 0)
      break;
    out.push(slug);
    let ref = STRICT_LOCATOR.exec(loc)[3];
    loc = ref.startsWith("patch:") ? parseRange(ref)?.source : void 0;
  }
  return out;
}

// src/lockfiles/yarn-classic.ts
import * as path4 from "node:path";
var HEADER = "# yarn lockfile v1", HEX403 = /^[0-9a-f]{40}$/i, CODELOAD2 = /^https:\/\/codeload\.github\.com\/[^/?#]+\/[^/?#]+\/tar\.gz\/([^/?#]+)$/i, GIT_MATCHERS = [/^git:/, /^git\+.+:/, /^ssh:/, /^https?:.+\.git$/, /^https?:.+\.git#.+/], GIT_HOSTS = ["github.com", "gitlab.com", "bitbucket.com", "bitbucket.org"], GITHUB_SHORTHAND = /^[^:@%/\s.-][^:@%/\s]*[/][^:@\s/%]+(?:#.*)?$/, SCHEME = /^[a-z][a-z0-9+.-]*:/i, SCALAR_FIELDS = /* @__PURE__ */ new Set(["version", "resolved", "integrity", "uid", "name", "registry"]), BLOCK_FIELDS = /* @__PURE__ */ new Set(["dependencies", "optionalDependencies", "permissions", "prebuiltVariants"]), dict = () => Object.create(null), has = (o, k) => Object.hasOwn(o, k);
function hasHeader(content) {
  let i = content.charCodeAt(0) === 65279 ? 1 : 0, n = content.length;
  while (i < n) {
    let eol = content.indexOf(`
`, i);
    if (eol < 0)
      eol = n;
    let e = eol;
    if (e > i && content[e - 1] === "\r")
      e--;
    if (e > i) {
      if (content[i] !== "#")
        return !1;
      if (content.slice(i, e) === HEADER)
        return !0;
    }
    i = eol + 1;
  }
  return !1;
}
function tokenizeLine(s, start, end, fail) {
  let toks = [], i = start;
  while (i < end) {
    let c = s[i];
    if (c === " ")
      i++;
    else if (c === '"') {
      let j = i + 1;
      for (;j < end; j++)
        if (s[j] === '"') {
          if (!(s[j - 1] === "\\" && s[j - 2] !== "\\"))
            break;
        }
      if (j >= end)
        throw fail("has an unterminated quote");
      let v;
      try {
        v = JSON.parse(s.slice(i, j + 1));
      } catch {
        throw fail("has an invalid quoted string");
      }
      if (typeof v !== "string")
        throw fail("has an invalid quoted string");
      toks.push({ t: "str", v }), i = j + 1;
    } else if (c === ":")
      toks.push({ t: "colon" }), i++;
    else if (c === ",")
      toks.push({ t: "comma" }), i++;
    else if (c === "#")
      throw fail("has a comment after content");
    else if (c >= "0" && c <= "9")
      throw fail("has a number token yarn reads as a number, not a string");
    else if (s.startsWith("true", i) || s.startsWith("false", i))
      throw fail("has a token yarn reads as a boolean");
    else if (c >= "a" && c <= "z" || c >= "A" && c <= "Z" || c === "/" || c === "." || c === "-") {
      let j = i;
      while (j < end && s[j] !== ":" && s[j] !== " " && s[j] !== ",")
        j++;
      toks.push({ t: "str", v: s.slice(i, j) }), i = j;
    } else
      throw fail("has a character yarn cannot tokenise");
  }
  return toks;
}
var isStr = (t) => t !== void 0 && t.t === "str";
function parseYarnV1Blocks(content, path) {
  if (!hasHeader(content)) {
    if (/^__metadata:/m.test(content))
      throw new LockfileError(`${path}: this is a Yarn Berry lockfile, not a Yarn 1 (classic) lockfile`);
    throw new LockfileError(`${path}: missing "${HEADER}" header`);
  }
  for (let c = content.indexOf("\r");c >= 0; c = content.indexOf("\r", c + 1))
    if (content[c + 1] !== `
`)
      throw new LockfileError(`${path}: contains a carriage return that is not part of a CRLF line ending`);
  let out = [], seenSpec = /* @__PURE__ */ new Set, n = content.length, cur, nested, gap = !1, lineNo = 0, i = content.charCodeAt(0) === 65279 ? 1 : 0;
  while (i <= n) {
    let eol = content.indexOf(`
`, i);
    if (eol < 0)
      eol = n;
    lineNo++;
    let end = eol;
    if (end > i && content[end - 1] === "\r")
      end--;
    let where = `${path}:${lineNo}`, fail = (m) => new LockfileError(`${where}: line ${m}`), ind = 0;
    while (i + ind < end && content[i + ind] === " ")
      ind++;
    let p = i + ind;
    if (p >= end) {
      if (ind > 0)
        throw fail("is whitespace only");
      gap = !0;
    } else if (content[p] === "#") {
      if (ind > 0)
        throw fail("has an indented comment");
      gap = !0;
    } else {
      if (ind % 2 !== 0)
        throw fail(`has bad indentation (${ind} spaces)`);
      let level = ind / 2;
      if (level > 2)
        throw fail(`has bad indentation (${ind} spaces)`);
      let toks = tokenizeLine(content, p, end, fail);
      if (level === 0) {
        let specs = [], k = 0;
        for (;; ) {
          let t = toks[k++];
          if (!isStr(t) || t.v === "")
            throw fail('is not a block header of specifiers ending in ":"');
          specs.push(t.v);
          let sep = toks[k++];
          if (sep?.t === "comma")
            continue;
          if (sep?.t === "colon" && k === toks.length)
            break;
          throw fail('is not a block header of specifiers ending in ":"');
        }
        for (let spec of specs) {
          if (seenSpec.has(spec))
            throw new LockfileError(`${where}: specifier ${quoteClip(spec)} appears twice`);
          seenSpec.add(spec);
        }
        cur = { line: lineNo, specifiers: specs, fields: dict() }, nested = void 0, out.push(cur);
      } else {
        if (cur === void 0)
          throw fail("is indented before any block header");
        if (gap)
          throw fail("follows a blank or comment line inside a block");
        let k0 = toks[0], k1 = toks[1];
        if (!isStr(k0) || k0.v === "" || toks.length !== 2 || k1 === void 0)
          throw fail('is not `key "value"` or `key:`');
        let key = k0.v, target;
        if (level === 1)
          target = cur.fields;
        else if (nested !== void 0)
          target = nested;
        else
          throw fail("is indented under a field that is not a block");
        if (has(target, key))
          throw new LockfileError(`${where}: duplicate key ${quoteClip(key)}`);
        if (k1.t === "colon") {
          if (level !== 1)
            throw fail("nests a block too deeply");
          let b = dict();
          cur.fields[key] = b, nested = b;
        } else if (k1.t === "str") {
          if (target[key] = k1.v, level === 1)
            nested = void 0;
        } else
          throw fail('is not `key "value"` or `key:`');
      }
      gap = !1;
    }
    i = eol + 1;
  }
  return out;
}
var validName = (n) => isValidPackageName(n);
function specifierName(spec) {
  let at = spec.indexOf("@", 1);
  if (at < 1)
    return;
  let name = spec.slice(0, at), range = spec.slice(at + 1);
  if (!validName(name))
    return;
  if (range.startsWith("npm:") || range.startsWith("yarn:")) {
    let real = range.slice(range.indexOf(":") + 1), rat = real.indexOf("@", 1), rname = rat < 0 ? real : real.slice(0, rat);
    if (!validName(rname))
      return;
    return { name: rname, range: rat < 0 ? "" : real.slice(rat + 1), raw: range };
  }
  return { name, range, raw: range };
}
var LEGACY_PROTO = /^[a-z0-9.+-]+:/i, LEGACY_SIMPLE_PATH = /^(\/\/?(?!\/)[^?\s]*)(\?[^\s]*)?$/, LEGACY_USER_HOST = /^\/\/[^@/]+@[^@/]+/, SLASHED_OLD = ["http", "https", "ftp", "gopher", "file"].flatMap((p) => [p, `${p}:`]), SLASHED_MODERN = /* @__PURE__ */ new Set([...SLASHED_OLD, "ws", "ws:", "wss", "wss:"]), SLASHED = { modern: SLASHED_MODERN, old: new Set(SLASHED_OLD) }, NON_HOST = /* @__PURE__ */ new Set([" ", '"', "%", "'", ";", "<", ">", "\\", "^", "`", "{", "|", "}"]), OLD_HOST_CHAR = /^[A-Za-z0-9.+_-]$/;
function legacyHostPath(url, modern) {
  let ws = (c) => modern ? c < 33 || c === 160 || c === 65279 : c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 160 || c === 65279, a = 0, b = url.length;
  while (a < b && ws(url.charCodeAt(a)))
    a++;
  while (b > a && ws(url.charCodeAt(b - 1)))
    b--;
  let rest = "", split = !1, hasAt = !1, hasHash = !1;
  for (let i = a;i < b; i++) {
    let c = url[i];
    if (!split) {
      if (c === "@")
        hasAt = !0;
      else if (c === "#")
        hasHash = split = !0;
      else if (c === "?")
        split = !0;
      else if (c === "\\") {
        rest += "/";
        continue;
      }
    } else if (c === "#")
      hasHash = !0;
    rest += c;
  }
  if (!hasHash && !hasAt && LEGACY_SIMPLE_PATH.test(rest))
    return;
  let proto = LEGACY_PROTO.exec(rest)?.[0];
  if (proto !== void 0)
    rest = rest.slice(proto.length);
  let lower = proto?.toLowerCase(), hostless = lower === "javascript:", slashes = !1;
  if (proto !== void 0 || LEGACY_USER_HOST.test(rest)) {
    if (slashes = rest.startsWith("//"), slashes && !hostless)
      rest = rest.slice(2);
  }
  let slashed = modern ? SLASHED.modern : SLASHED.old;
  if (hostless || !(slashes || proto !== void 0 && !slashed.has(proto)))
    return;
  let at = -1, nonHost = -1;
  for (let i = 0;i < rest.length; i++) {
    let c = rest[i];
    if (modern && (c === "\t" || c === `
` || c === "\r"))
      rest = rest.slice(0, i) + rest.slice(i + 1), i--;
    else if (NON_HOST.has(c) || c === "\t" || c === `
` || c === "\r") {
      if (nonHost === -1)
        nonHost = i;
    } else if (c === "#" || c === "/" || c === "?") {
      if (nonHost === -1)
        nonHost = i;
      break;
    } else if (c === "@")
      at = i, nonHost = -1;
  }
  let host = nonHost === -1 ? rest.slice(at + 1) : rest.slice(at + 1, nonHost);
  rest = nonHost === -1 ? "" : rest.slice(nonHost);
  let port = /:[0-9]*$/.exec(host);
  if (port)
    host = host.slice(0, host.length - port[0].length);
  let hostname = host, ipv6 = hostname.startsWith("[") && hostname.endsWith("]");
  if (!ipv6)
    for (let i = 0;i < hostname.length; i++) {
      let c = hostname[i];
      if (!(modern ? !"/\\#?:".includes(c) : OLD_HOST_CHAR.test(c) || c.charCodeAt(0) > 127)) {
        rest = `/${hostname.slice(i)}${rest}`, hostname = hostname.slice(0, i);
        break;
      }
    }
  let nonAscii = /[^\x00-\x7f]/.test(hostname);
  if (hostname = hostname.length > 255 ? "" : hostname.toLowerCase(), ipv6)
    hostname = hostname.slice(1, -1);
  let hash = rest.indexOf("#"), p = hash < 0 ? rest : rest.slice(0, hash);
  if (p === "" && hostname !== "" && slashed.has(lower))
    p = "/";
  return { hostname, path: p, nonAscii };
}
function gitHostVerdict(raw) {
  let verdict = (modern) => {
    let u = legacyHostPath(raw, modern);
    if (u === void 0 || u.path === "")
      return { git: !1, maybe: !1 };
    let two = u.path.split("/").filter((x) => x !== "").length === 2;
    return { git: two && GIT_HOSTS.includes(u.hostname), maybe: two && u.nonAscii };
  }, m = verdict(!0), o = verdict(!1);
  if (m.git && o.git)
    return "git";
  if (m.git || o.git || m.maybe || o.maybe)
    return "ambiguous";
  return;
}
function yarnRangeKind(raw) {
  if (GIT_MATCHERS.some((m) => m.test(raw)))
    return "git";
  let host = gitHostVerdict(raw);
  if (host !== void 0)
    return host;
  if (raw.startsWith("http://") || raw.startsWith("https://"))
    return "tarball";
  if (!raw.includes("@") && (raw.endsWith(".tgz") || raw.endsWith(".tar.gz")))
    return raw.startsWith("file:") ? "file" : "tarball";
  if (raw.startsWith("github:") || GITHUB_SHORTHAND.test(raw))
    return "hosted-git";
  if (raw.startsWith("file:") || /^\.{1,2}[\\/]/.test(raw) || path4.posix.isAbsolute(raw) || path4.win32.isAbsolute(raw))
    return "file";
  if (raw.startsWith("link:"))
    return "link";
  if (raw.startsWith("gist:"))
    return "git";
  if (raw.startsWith("gitlab:") || raw.startsWith("bitbucket:"))
    return "hosted-git";
  return "other";
}
var XR = "(?:0|[1-9][0-9]{0,8}|[xX*])", PARTIAL2 = `${XR}(?:\\.${XR}){0,2}`, COMPARATOR2 = `(?:[<>]=?|=|~|\\^)?${PARTIAL2}`, SET2 = `(?:${PARTIAL2} - ${PARTIAL2}|${COMPARATOR2}(?: ${COMPARATOR2})*)`, SURE_SEMVER_RANGE = new RegExp(`^(?:${SET2}(?: \\|\\| ${SET2})*)?$`), shadowable = (raw, kind) => kind === "other" && !raw.includes(":") && !raw.includes("@") && !SURE_SEMVER_RANGE.test(raw), localPath = (raw) => raw.startsWith("file:") ? raw.slice(5) : raw;
function registryLayout5(url, name, version) {
  let p;
  try {
    p = decodeURIComponent(new URL(url).pathname);
  } catch {
    return !1;
  }
  let base = name.slice(name.lastIndexOf("/") + 1);
  return p.endsWith(`/${name}/-/${base}-${version}.tgz`);
}
var yarnClassicAdapter = {
  pm: "yarn-classic",
  filenames: ["yarn.lock"],
  accepts: hasHeader,
  parse(content, lockfilePath) {
    let out = [];
    for (let h of parseYarnV1Blocks(content, lockfilePath)) {
      let bad = (what) => new LockfileError(`${lockfilePath}:${h.line}: entry ${quoteClip(h.specifiers[0])} ${what}`), name, kinds = /* @__PURE__ */ new Set, localRanges = /* @__PURE__ */ new Set, shadows = [], headerNames = /* @__PURE__ */ new Set;
      for (let spec of h.specifiers) {
        headerNames.add(spec.slice(0, spec.indexOf("@", 1)));
        let sn = specifierName(spec);
        if (sn === void 0)
          throw bad(`has an invalid specifier ${quoteClip(spec)}`);
        if (name !== void 0 && name !== sn.name)
          throw bad("has specifiers for different package names");
        name = sn.name, headerNames.add(sn.name);
        let kind = yarnRangeKind(sn.raw);
        if (kind === "ambiguous")
          throw bad(`has a range yarn may route to a git host: ${quoteClip(sn.raw)}`);
        if (kinds.add(kind), localRanges.add(kind === "file" ? `file:${localPath(sn.raw)}` : sn.raw), shadowable(sn.raw, kind) && !shadows.includes(sn.raw))
          shadows.push(sn.raw);
      }
      for (let [f, v] of Object.entries(h.fields))
        if (typeof v !== "string" ? !BLOCK_FIELDS.has(f) : !SCALAR_FIELDS.has(f))
          throw bad(has(h.fields, f) && (BLOCK_FIELDS.has(f) || SCALAR_FIELDS.has(f)) ? `has invalid "${f}"` : `has unknown field ${quoteClip(f)}`);
      let scalar = (f, allowEmpty = !1) => {
        let v = h.fields[f];
        if (v === void 0)
          return;
        if (typeof v !== "string" || v === "" && !allowEmpty)
          throw bad(`has invalid "${f}"`);
        return v;
      }, version = scalar("version");
      if (version === void 0)
        throw bad('has no "version"');
      let integrity = scalar("integrity");
      scalar("uid", !0);
      let nameField = scalar("name");
      if (nameField !== void 0 && !headerNames.has(nameField))
        throw bad('has a "name" that differs from its specifiers');
      let registry = scalar("registry");
      if (registry !== void 0 && registry !== "npm" && registry !== "yarn")
        throw bad('has an unsupported "registry"');
      let rawResolved = scalar("resolved"), source, resolved, commit, only = kinds.size === 1 ? [...kinds][0] : void 0, mismatch = () => bad('has a "resolved" that does not match how yarn routes its specifiers');
      if (rawResolved === void 0) {
        if (only === "file")
          source = "file";
        else if (only === "link")
          source = "link";
        else
          throw bad('has no "resolved"');
        if (localRanges.size !== 1)
          throw bad('has different file:/link: ranges and no "resolved"');
        resolved = [...localRanges][0];
      } else {
        let hash = rawResolved.indexOf("#"), url = rawResolved, frag;
        if (hash >= 0) {
          if (frag = rawResolved.slice(hash + 1), HEX403.test(frag))
            url = rawResolved.slice(0, hash);
        }
        resolved = url;
        let sha = frag !== void 0 && HEX403.test(frag) ? frag.toLowerCase() : void 0, cl = CODELOAD2.exec(url);
        if (only === "file") {
          let dir = `file:${localPath(url)}`;
          if (localRanges.size !== 1 || !localRanges.has(dir))
            throw mismatch();
          source = "file", resolved = dir;
        } else if (url.startsWith("file:"))
          throw mismatch();
        else if (url.startsWith("link:")) {
          if (only !== "link" || localRanges.size !== 1 || !localRanges.has(url) || hash >= 0)
            throw mismatch();
          source = "link";
        } else if (kinds.has("file") || kinds.has("link"))
          throw mismatch();
        else if (cl || url.startsWith("git+") || url.startsWith("git://"))
          if ([...kinds].every((k) => k === "git" || k === "hosted-git")) {
            if (source = "git", cl) {
              if (HEX403.test(cl[1]))
                commit = cl[1].toLowerCase();
            } else if (sha !== void 0)
              commit = sha;
          } else if (only === "tarball" && cl)
            source = "tarball";
          else
            throw mismatch();
        else if (!SCHEME.test(url))
          throw bad('has an unsupported "resolved" URL');
        else if (only === "git" && sha !== void 0)
          source = "git", commit = sha;
        else if (/^https?:\/\//.test(url) && only === "other" && registryLayout5(url, name, version))
          source = "registry";
        else
          source = "tarball";
      }
      let pkg = {
        name,
        version,
        source,
        hasInstallScript: "unknown",
        lockfile: lockfilePath,
        line: h.line
      };
      if (resolved !== void 0)
        pkg.resolved = resolved;
      if (integrity !== void 0)
        pkg.integrity = integrity;
      if (commit !== void 0)
        pkg.commit = commit;
      if (shadows.length > 0)
        pkg.localShadow = shadows;
      out.push(pkg);
    }
    return out;
  }
};

// src/lockfiles/detect.ts
class BinaryLockfileError extends LockfileError {
  name = "BinaryLockfileError";
}
var adapters = [];
function registerAdapter(adapter) {
  if (!adapters.includes(adapter))
    adapters.push(adapter);
}
function registeredAdapters() {
  return [...adapters];
}
registerAdapter(npmAdapter);
registerAdapter(pnpmAdapter);
registerAdapter(yarnClassicAdapter);
registerAdapter(yarnBerryAdapter);
registerAdapter(bunAdapter);
registerAdapter(denoAdapter);
var ORDER = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "deno.lock"
];
async function checkYarnFormat(read, adapter) {
  if (adapter.pm !== "yarn-classic" && adapter.pm !== "yarn-berry")
    return;
  let text = await read("package.json");
  if (text === void 0)
    return;
  let doc;
  try {
    doc = JSON.parse(text.charCodeAt(0) === 65279 ? text.slice(1) : text);
  } catch {
    return;
  }
  let pm = typeof doc === "object" && doc !== null ? doc.packageManager : void 0;
  if (typeof pm !== "string")
    return;
  let m = /^yarn@([0-9]+)(?:[.+]|$)/.exec(pm);
  if (m === null)
    return;
  if (Number(m[1]) >= 2 !== (adapter.pm === "yarn-berry"))
    throw new LockfileError(`yarn.lock: lockfile format does not match packageManager ${quoteClip(pm)}`);
}
async function detectLockfiles(read, exists) {
  let out = [];
  if (await exists("bun.lockb") && !await exists("bun.lock"))
    throw new BinaryLockfileError("bun.lockb is a binary lockfile and cannot be read; run `bun install --save-text-lockfile` to produce bun.lock");
  for (let name of ORDER) {
    let content = await read(name);
    if (content === void 0)
      continue;
    if (name === "package-lock.json" && await read("npm-shrinkwrap.json") !== void 0)
      continue;
    let adapter = adapters.find((a) => a.filenames.includes(name) && (a.accepts?.(content) ?? !0));
    if (!adapter)
      throw new LockfileError(`unsupported lockfile format: ${JSON.stringify(name)}`);
    await checkYarnFormat(read, adapter), out.push({ path: name, adapter, content });
  }
  if (out.length === 0)
    throw new NoLockfileError("no supported lockfile found");
  return out;
}

// src/registry/effective.ts
var NPM_DEFAULT = "https://registry.npmjs.org/", YARN_DEFAULT = "https://registry.yarnpkg.com/", JSR_DEFAULT = "https://npm.jsr.io/";
function normalizeRegistryUrl(raw) {
  let t = raw.trim();
  if (t === "" || t.includes("\\"))
    return;
  let u;
  try {
    u = new URL(t);
  } catch {
    return;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:")
    return;
  if (u.username !== "" || u.password !== "" || u.search !== "" || u.hash !== "")
    return;
  let path = u.pathname.endsWith("/") ? u.pathname : `${u.pathname}/`;
  return `${u.origin}${path}`;
}
var scopeOf = (name) => {
  if (!name.startsWith("@"))
    return;
  let slash = name.indexOf("/");
  return slash < 0 ? void 0 : name.slice(1, slash);
}, envGet = (env, lower) => {
  let hit;
  for (let [k, v] of Object.entries(env))
    if (k.toLowerCase() === lower && v !== void 0)
      hit = v;
  return hit;
}, envHas = (env, lower) => envGet(env, lower) !== void 0, UNKNOWN = () => {
  return;
}, valueOf = (raw) => {
  let url = raw.includes("$") ? void 0 : normalizeRegistryUrl(raw);
  return url === void 0 || url !== raw && url !== `${raw}/` ? "unknown" : { url };
}, pick = (v) => v === "unknown" ? void 0 : v.url;
async function berryRegistry(read, env) {
  if (envHas(env, "yarn_rc_filename"))
    return UNKNOWN;
  let text = await read(".yarnrc.yml"), doc = {};
  if (text !== void 0) {
    try {
      doc = parseStrictYaml(text, { failsafe: !0, yarnSubset: !0, sequences: !0, singleQuotes: !0 });
    } catch {
      return UNKNOWN;
    }
    if (doc === null || doc === void 0 || doc === "")
      doc = {};
    if (!isObj3(doc))
      return UNKNOWN;
  }
  let rc = doc, top = { url: YARN_DEFAULT }, rcTop = rc.npmRegistryServer;
  if (rcTop !== void 0)
    top = typeof rcTop === "string" ? valueOf(rcTop) : "unknown";
  let envTop = envGet(env, "yarn_npm_registry_server");
  if (envTop !== void 0)
    top = valueOf(envTop);
  let scopes = rc.npmScopes, scopeOfName;
  if (scopes === void 0)
    scopeOfName = () => {
      return;
    };
  else if (!isObj3(scopes) || "onConflict" in scopes || "value" in scopes)
    scopeOfName = () => "unknown";
  else
    scopeOfName = (scope) => {
      if (!Object.prototype.hasOwnProperty.call(scopes, scope))
        return;
      let s = scopes[scope];
      if (!isObj3(s) || "onConflict" in s || "value" in s)
        return "unknown";
      let v = s.npmRegistryServer;
      if (v === void 0)
        return { url: YARN_DEFAULT };
      return typeof v === "string" ? valueOf(v) : "unknown";
    };
  let withJsr = scopeOfName;
  scopeOfName = (scope) => withJsr(scope) ?? (scope === "jsr" ? { url: JSR_DEFAULT } : void 0);
  let envScopes = envHas(env, "yarn_npm_scopes");
  return (name) => {
    let scope = scopeOf(name);
    if (scope !== void 0) {
      if (envScopes)
        return;
      let s = scopeOfName(scope);
      if (s !== void 0)
        return pick(s);
    }
    return pick(top);
  };
}
var CANONICAL_SCOPE_KEY = /^@[a-z0-9][a-z0-9._~-]*:registry$/;
function iniKey(raw) {
  let v = raw.trim();
  if (v.length > 1 && (v.startsWith('"') && v.endsWith('"') || v.startsWith("'") && v.endsWith("'"))) {
    if (v.startsWith("'"))
      v = v.slice(1, -1);
    try {
      v = String(JSON.parse(v));
    } catch {}
  } else {
    let out = "", esc = !1;
    for (let ch of v)
      if (esc)
        out += "\\;#".includes(ch) ? ch : `\\${ch}`, esc = !1;
      else if (ch === ";" || ch === "#")
        break;
      else if (ch === "\\")
        esc = !0;
      else
        out += ch;
    v = (esc ? `${out}\\` : out).trim();
  }
  return v.length > 2 && v.endsWith("[]") ? v.slice(0, -2) : v;
}
var CREDENTIAL_KEY = /^\/\/.*:(?:_authToken|_auth|username|_password|email|certfile|keyfile)$/, envExpandedKey = (key) => key.includes("${") && !CREDENTIAL_KEY.test(key);
function npmrcRawKeys(text) {
  let out = [];
  for (let line of text.split(/\r?\n|\r/)) {
    let t = line.trim();
    if (t === "" || t.startsWith("#") || t.startsWith(";") || t.startsWith("["))
      continue;
    let eq = t.indexOf("=");
    out.push(iniKey(eq < 0 ? t : t.slice(0, eq)));
  }
  return out;
}
function npmrcLayer(text, env) {
  let out = { scopes: /* @__PURE__ */ new Map };
  for (let line of text.split(/\r?\n|\r/)) {
    let t = line.trim();
    if (t === "" || t.startsWith("#") || t.startsWith(";"))
      continue;
    if (t.startsWith("["))
      return;
    let eq = t.indexOf("=");
    if (eq < 0 && /registry$/i.test(iniKey(t)))
      return;
    if (eq <= 0)
      continue;
    let key = t.slice(0, eq).trim();
    if (envExpandedKey(iniKey(key)))
      return;
    if (!/registry$/i.test(iniKey(key)))
      continue;
    let isReg = key === "registry";
    if (!isReg && !CANONICAL_SCOPE_KEY.test(key))
      return;
    let v = t.slice(eq + 1).trim();
    if (/[;#\\]/.test(v))
      return;
    if (v.length >= 2 && (v.startsWith('"') && v.endsWith('"') || v.startsWith("'") && v.endsWith("'")))
      v = v.slice(1, -1);
    let ok = !0;
    v = v.replace(/\$\{([^}]*)\}/g, (_m, n) => {
      let e = /^[A-Za-z0-9_]+$/.test(n) ? env[n] : void 0;
      if (e === void 0)
        ok = !1;
      return e ?? "";
    });
    let val = ok ? valueOf(v) : "unknown";
    if (isReg)
      out.registry = val;
    else
      out.scopes.set(key.slice(1, -9), val);
  }
  return out;
}
async function npmStyleRegistry(read, machine, fallback) {
  let project = await read(".npmrc"), layers = [], envReg = envGet(machine.env, "npm_config_registry"), envLayer = { scopes: /* @__PURE__ */ new Map };
  if (envReg !== void 0)
    envLayer.registry = valueOf(envReg);
  layers.push(envLayer);
  for (let text of [project, machine.userNpmrc]) {
    if (text === void 0)
      continue;
    let l = npmrcLayer(text, machine.env);
    if (l === void 0)
      return UNKNOWN;
    layers.push(l);
  }
  return (name) => {
    let scope = scopeOf(name);
    if (scope !== void 0)
      for (let l of layers) {
        let s = l.scopes.get(scope);
        if (s !== void 0)
          return pick(s);
      }
    for (let l of layers)
      if (l.registry !== void 0)
        return pick(l.registry);
    return fallback;
  };
}
var DENO_JSR_DEFAULT = "https://npm.jsr.io/", DENO_SCOPE_KEY = /^@([a-z0-9][a-z0-9._~-]*):registry$/, DENO_HOST_KEY = /^\/\/[^\s"'#;\\=]*$/;
function denoNpmrcLayer(text) {
  if (/[^\t\n\r\x20-\x7e]|\r(?!\n)/.test(text))
    return;
  let out = { scopes: /* @__PURE__ */ new Map };
  for (let raw of text.split(`
`)) {
    let t = (raw.endsWith("\r") ? raw.slice(0, -1) : raw).trim();
    if (t === "" || t.startsWith("#") || t.startsWith(";"))
      continue;
    if (t.startsWith("["))
      return;
    let eq = t.indexOf("="), key = (eq < 0 ? t : t.slice(0, eq)).trim();
    if (DENO_HOST_KEY.test(key))
      continue;
    if (!/registry/i.test(t))
      continue;
    if (eq < 0)
      return;
    let value = t.slice(eq + 1).trim(), q = /^"([^"\\]*)"$|^'([^'\\]*)'$/.exec(value);
    if (q !== null)
      value = (q[1] ?? q[2]).trim();
    if (!/^[^\s"'#;\\$]+$/.test(value))
      return;
    let v = valueOf(value);
    if (key === "registry")
      out.registry = v;
    else {
      let m = DENO_SCOPE_KEY.exec(key);
      if (m === null)
        return;
      out.scopes.set(m[1], v);
    }
  }
  return out;
}
async function denoRegistry(read, machine) {
  let env = machine.env;
  if (env.NPM_CONFIG_REPLACE_REGISTRY_HOST !== void 0 || env.npm_config_replace_registry_host !== void 0)
    return UNKNOWN;
  if (machine.userConfigNotHome === !0)
    return UNKNOWN;
  let layers = [];
  for (let text of [await read(".npmrc"), machine.userNpmrc]) {
    if (text === void 0)
      continue;
    let l = denoNpmrcLayer(text);
    if (l === void 0)
      return UNKNOWN;
    layers.push(l);
  }
  let envRaw = env.NPM_CONFIG_REGISTRY, envReg = envRaw === void 0 ? void 0 : valueOf(envRaw), jsrRaw = env.JSR_NPM_URL, jsr = jsrRaw === void 0 ? { url: DENO_JSR_DEFAULT } : valueOf(jsrRaw);
  return (name) => {
    let scope = scopeOf(name);
    if (scope !== void 0) {
      for (let l of layers) {
        let s = l.scopes.get(scope);
        if (s !== void 0)
          return pick(s);
      }
      if (scope === "jsr")
        return pick(jsr);
    }
    if (envReg !== void 0)
      return pick(envReg);
    for (let l of layers)
      if (l.registry !== void 0)
        return pick(l.registry);
    return NPM_DEFAULT;
  };
}
var BUN_ENV = ["BUN_CONFIG_REGISTRY", "NPM_CONFIG_REGISTRY", "npm_config_registry"];
async function bunRegistry(read, machine) {
  if ((await bunDotenvKeys(read, machine.env)).some((k) => k.token === UNREADABLE || isBunRegistryKey(k.token)))
    return UNKNOWN;
  let toml = await read("bunfig.toml"), bunfig = toml === void 0 ? { scopes: /* @__PURE__ */ new Map } : bunfigLayer(toml);
  if (bunfig === void 0)
    return UNKNOWN;
  let npmrcs = [];
  for (let text of [await read(".npmrc"), machine.userNpmrc]) {
    if (text === void 0)
      continue;
    let l = npmrcLayer(text, machine.env);
    if (l === void 0)
      return UNKNOWN;
    npmrcs.push(l);
  }
  let envKey = BUN_ENV.find((k) => machine.env[k] !== void 0), envReg = envKey === void 0 ? void 0 : valueOf(machine.env[envKey]), layers = [bunfig, ...npmrcs];
  return (name) => {
    let scope = scopeOf(name);
    if (scope !== void 0)
      for (let l of layers) {
        let s = l.scopes.get(scope);
        if (s !== void 0)
          return pick(s);
      }
    if (envReg !== void 0)
      return pick(envReg);
    for (let l of layers)
      if (l.registry !== void 0)
        return pick(l.registry);
    return NPM_DEFAULT;
  };
}
async function bunDotenvFiles(read, env) {
  if (read.list === void 0) {
    let files = [".env", ".env.local"];
    for (let n of ["production", "development", "test", env.NODE_ENV])
      if (n !== void 0 && /^[A-Za-z0-9_-]+$/.test(n))
        files.push(`.env.${n}`, `.env.${n}.local`);
    return [...new Set(files)];
  }
  let ents;
  try {
    ents = await read.list("");
  } catch (e) {
    if (!(e instanceof UsageError))
      throw e;
    return "unlistable";
  }
  return (ents ?? []).filter((d) => d.kind !== "dir" && d.name.toLowerCase().startsWith(".env")).map((d) => d.name).sort();
}
var UNREADABLE = "\x00unreadable";
async function bunDotenvKeys(read, env) {
  let out = [], files = await bunDotenvFiles(read, env);
  if (files === "unlistable")
    return [{ file: "the repository root", token: UNREADABLE }];
  for (let file of files) {
    let text;
    try {
      text = await read(file);
    } catch (e) {
      if (!(e instanceof UsageError))
        throw e;
      out.push({ file, token: UNREADABLE });
      continue;
    }
    if (text === void 0)
      continue;
    for (let m of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g))
      out.push({ file, token: m[0].toUpperCase() });
  }
  return out;
}
var isBunConfigKey = (t) => t.startsWith("BUN_CONFIG_") || t.startsWith("NPM_CONFIG_") || t === "NPM_CONFIG" || t === "BUN_CONFIG", isBunRegistryKey = (t) => isBunConfigKey(t) && t.includes("REGISTRY"), isBunCacheKey = (t) => t.startsWith("BUN_INSTALL") || t === "XDG_CACHE_HOME" || t === "BUN_MANIFEST_CACHE", CACHE_REDIRECT_NOTE = "package-manager cache redirected into the repository";
function npmrcKeys(text) {
  let out = [];
  for (let line of text.split(/\r?\n|\r/)) {
    let t = line.trim();
    if (t === "" || t.startsWith("#") || t.startsWith(";") || t.startsWith("["))
      continue;
    let eq = t.indexOf("="), raw = eq < 0 ? t : t.slice(0, eq);
    out.push(raw.includes("\\") ? "\\" : iniKey(raw).toLowerCase());
  }
  return out;
}
async function pmInstallRedirect(pm, read, machine = { env: {} }) {
  if (pm === "bun") {
    let toml = await read("bunfig.toml");
    if (toml !== void 0 && (/cache|global/i.test(toml) || toml.includes("\\") && bunfigLayer(toml) === void 0))
      return `${CACHE_REDIRECT_NOTE} (bunfig.toml sets a cache or global directory)`;
    let npmrc = await read(".npmrc");
    if (npmrc !== void 0 && (npmrcKeys(npmrc).some((k) => k.includes("cache") || k.includes("\\")) || npmrcRawKeys(npmrc).some(envExpandedKey)))
      return `${CACHE_REDIRECT_NOTE} (.npmrc sets a cache directory, or a key read from the environment)`;
    for (let { file, token } of await bunDotenvKeys(read, machine.env)) {
      if (token === UNREADABLE)
        return `${CACHE_REDIRECT_NOTE} (cannot read ${file}, which bun loads)`;
      if (isBunCacheKey(token))
        return `${CACHE_REDIRECT_NOTE} (${file} sets ${token})`;
      if (isBunConfigKey(token) && !isBunRegistryKey(token))
        return `${file} sets ${token}, which changes what bun installs`;
    }
    return;
  }
  if (pm === "pnpm") {
    let npmrc = await read(".npmrc"), keys = npmrc === void 0 ? [] : npmrcKeys(npmrc).map((k) => k.replace(/[-_]/g, ""));
    if (keys.some((k) => k.includes("storedir") || k.includes("\\")))
      return `${CACHE_REDIRECT_NOTE} (.npmrc sets a pnpm store directory)`;
    if (keys.some((k) => k.includes("modulesdir")))
      return `${CACHE_REDIRECT_NOTE} (.npmrc sets a pnpm modules directory)`;
    if (npmrc !== void 0 && npmrcRawKeys(npmrc).some(envExpandedKey))
      return `${CACHE_REDIRECT_NOTE} (an .npmrc key is read from the environment)`;
    let ws = await read("pnpm-workspace.yaml");
    if (ws !== void 0) {
      let doc;
      try {
        doc = parseStrictYaml(ws);
      } catch (e) {
        if (!(e instanceof StrictYamlError))
          throw e;
        return `${CACHE_REDIRECT_NOTE} (cannot read pnpm-workspace.yaml: ${e.message})`;
      }
      let keys = (isObj3(doc) ? Object.keys(doc) : []).map((k) => k.toLowerCase().replace(/[-_]/g, ""));
      if (/store[-_]?dir/i.test(ws) || keys.some((k) => k.includes("storedir")))
        return `${CACHE_REDIRECT_NOTE} (pnpm-workspace.yaml sets a pnpm store directory)`;
      if (/modules[-_]?dir/i.test(ws) || keys.some((k) => k.includes("modulesdir")))
        return `${CACHE_REDIRECT_NOTE} (pnpm-workspace.yaml sets a pnpm modules directory)`;
    }
  }
  return;
}
var TOML_BARE = /^[A-Za-z0-9_-]+$/, BUN_SCOPE = /^@?([a-z0-9][a-z0-9._~-]*)$/, TOML_ODD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]|\r(?!\n)/;
function bunfigLayer(text) {
  if (TOML_ODD.test(text))
    return;
  let out = { scopes: /* @__PURE__ */ new Map }, section = [], seenTables = /* @__PURE__ */ new Set, seenKeys = /* @__PURE__ */ new Set;
  for (let raw of text.split(`
`)) {
    let line = raw.endsWith("\r") ? raw.slice(0, -1) : raw, i = skipWs(line, 0);
    if (i >= line.length || line[i] === "#")
      continue;
    if (line[i] === "[") {
      if (line[i + 1] === "[")
        return;
      let k = tomlKey(line, skipWs(line, i + 1));
      if (k === void 0 || k.key.quoted.some((q) => q))
        return;
      if (i = skipWs(line, k.end), line[i] !== "]" || !restIsComment(line, i + 1))
        return;
      section = k.key.parts;
      let id = section.join(".");
      if (seenTables.has(id) || headerArea(section) === "unknown")
        return;
      seenTables.add(id);
      continue;
    }
    let k = tomlKey(line, i);
    if (k === void 0)
      return;
    if (i = skipWs(line, k.end), line[i] !== "=")
      return;
    let vStart = skipWs(line, i + 1), full = [...section, ...k.key.parts], quoted = [...section.map(() => !1), ...k.key.quoted], id = full.join("\x00");
    if (seenKeys.has(id))
      return;
    seenKeys.add(id);
    let area = installArea(full);
    if (area === "unknown")
      return;
    if (area === "other") {
      if (quoted.some((q) => q))
        return;
      let end = skipValue(line, vStart);
      if (end === void 0 || !restIsComment(line, end))
        return;
      continue;
    }
    if (quoted.some((q, n) => q && !(area === "scope" && n === 2)))
      return;
    let v = registryValue(line, vStart);
    if (v === void 0)
      return;
    if (area === "registry")
      out.registry = valueOf(v);
    else {
      let m = BUN_SCOPE.exec(full[2]);
      if (m === null || out.scopes.has(m[1]))
        return;
      out.scopes.set(m[1], valueOf(v));
    }
  }
  return out;
}
function installArea(p) {
  let [head, second] = p;
  if (head !== "install")
    return head?.toLowerCase() === "install" ? "unknown" : "other";
  if (second === void 0)
    return "unknown";
  if (second === "registry")
    return p.length === 2 ? "registry" : "unknown";
  if (second === "scopes")
    return p.length === 3 ? "scope" : "unknown";
  return second.toLowerCase() === "registry" || second.toLowerCase() === "scopes" ? "unknown" : "other";
}
function headerArea(p) {
  let [head, second] = p;
  if (head !== "install")
    return head?.toLowerCase() === "install" ? "unknown" : "ok";
  if (second === void 0)
    return "ok";
  if (second === "scopes")
    return p.length === 2 ? "ok" : "unknown";
  return second === "registry" || second.toLowerCase() === "registry" || second.toLowerCase() === "scopes" ? "unknown" : "ok";
}
var skipWs = (s, i) => {
  while (i < s.length && (s[i] === " " || s[i] === "\t"))
    i++;
  return i;
}, restIsComment = (s, i) => {
  let j = skipWs(s, i);
  return j >= s.length || s[j] === "#";
};
function tomlKey(s, i) {
  let key = { parts: [], quoted: [] };
  for (;; ) {
    let q = s[i];
    if (q === '"' || q === "'") {
      let end = s.indexOf(q, i + 1);
      if (end < 0)
        return;
      let part = s.slice(i + 1, end);
      if (part.includes("\\") || part.includes('"') || part.includes("'"))
        return;
      key.parts.push(part), key.quoted.push(!0), i = end + 1;
    } else {
      let j = i;
      while (j < s.length && /[A-Za-z0-9_-]/.test(s[j]))
        j++;
      let part = s.slice(i, j);
      if (!TOML_BARE.test(part))
        return;
      key.parts.push(part), key.quoted.push(!1), i = j;
    }
    let k = skipWs(s, i);
    if (s[k] !== ".")
      return { key, end: i };
    i = skipWs(s, k + 1);
  }
}
function plainString(s, i) {
  let q = s[i];
  if (q !== '"' && q !== "'")
    return;
  if (s.startsWith(q.repeat(3), i))
    return;
  let end = s.indexOf(q, i + 1);
  if (end < 0)
    return;
  let text = s.slice(i + 1, end);
  if (q === '"' && text.includes("\\"))
    return;
  return { text, end: end + 1 };
}
function registryValue(s, i) {
  let str = plainString(s, i);
  if (str !== void 0)
    return restIsComment(s, str.end) ? str.text : void 0;
  if (s[i] !== "{")
    return;
  let fields = /* @__PURE__ */ new Map;
  if (i = skipWs(s, i + 1), s[i] === "}")
    return;
  for (;; ) {
    let k = tomlKey(s, i);
    if (k === void 0 || k.key.parts.length !== 1 || k.key.quoted[0] === !0)
      return;
    let name = k.key.parts[0];
    if (i = skipWs(s, k.end), s[i] !== "=")
      return;
    let v = plainString(s, skipWs(s, i + 1));
    if (v === void 0 || fields.has(name))
      return;
    if (fields.set(name, v.text), i = skipWs(s, v.end), s[i] === ",") {
      i = skipWs(s, i + 1);
      continue;
    }
    if (s[i] !== "}" || !restIsComment(s, i + 1))
      return;
    return fields.get("url");
  }
}
function skipValue(s, i) {
  let depth = 0, j = i;
  if (j >= s.length)
    return;
  while (j < s.length) {
    let c = s[j];
    if (c === '"' || c === "'") {
      if (s.startsWith(c.repeat(3), j))
        return;
      let k = j + 1;
      while (k < s.length && s[k] !== c)
        k += c === '"' && s[k] === "\\" ? 2 : 1;
      if (k >= s.length)
        return;
      j = k + 1;
    } else if (c === "[" || c === "{")
      depth++, j++;
    else if (c === "]" || c === "}") {
      if (--depth < 0)
        return;
      j++;
    } else if (c === "#" && depth === 0)
      break;
    else if (c === "#")
      return;
    else
      j++;
  }
  if (depth !== 0)
    return;
  let v = s.slice(i, j).trim();
  if (v === "" || !/^["'[{]/.test(v) && !/^[A-Za-z0-9_+:.-]+$/.test(v))
    return;
  return j;
}
async function pmRegistryFor(pm, read, machine = { env: {} }) {
  switch (pm) {
    case "yarn-berry":
      return berryRegistry(read, machine.env);
    case "yarn-classic":
      if (await read(".yarnrc") !== void 0)
        return UNKNOWN;
      return npmStyleRegistry(read, machine, YARN_DEFAULT);
    case "bun":
      return bunRegistry(read, machine);
    case "deno":
      return denoRegistry(read, machine);
    case "npm":
    case "pnpm":
      return npmStyleRegistry(read, machine, NPM_DEFAULT);
  }
}
var DEFAULTS = /* @__PURE__ */ new Set([NPM_DEFAULT, YARN_DEFAULT]);
function sameRegistry(pm, ours) {
  let a = normalizeRegistryUrl(pm), b = normalizeRegistryUrl(ours);
  if (a === void 0 || b === void 0)
    return !1;
  return a === b || DEFAULTS.has(a) && DEFAULTS.has(b);
}
function underRegistry(url, pm, ours) {
  if (!sameRegistry(pm, ours))
    return !1;
  let u;
  try {
    u = new URL(url);
  } catch {
    return !1;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:" || u.username !== "" || u.password !== "")
    return !1;
  let at = `${u.origin}${u.pathname}`, p = normalizeRegistryUrl(pm), o = normalizeRegistryUrl(ours);
  return at.startsWith(p) || at.startsWith(o) || DEFAULTS.has(o) && [...DEFAULTS].some((d) => at.startsWith(d));
}
function pmTarballUrl(pm, registry, name, version) {
  let base = name.slice(name.lastIndexOf("/") + 1), path = pm === "yarn-berry" && name.startsWith("@") ? name.replace("/", "%2f") : name;
  return `${registry}${path}/-/${base}-${version}.tgz`;
}

// src/version.ts
var VERSION = "0.1.2";

// src/core/pins.ts
var PIN_FILENAME = "scriptkitty.lock.json";

class PinFileError extends Error {
  name = "PinFileError";
}
var MAX_NOTE = 500, MAX_ECHO = 80, DIGEST_RE = /^[0-9a-f]{64}$/, CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/, SOURCE_KINDS = /* @__PURE__ */ new Set(["git", "tarball", "file", "link", "workspace"]), nullMap = () => Object.create(null), has2 = (o, k) => Object.prototype.hasOwnProperty.call(o, k), clip = (s) => s.length > MAX_ECHO ? `${s.slice(0, MAX_ECHO)}...` : s, key = (s) => JSON.stringify(clip(s));
function emptyPins() {
  return { version: 1, registry: nullMap(), sources: nullMap() };
}
function clonePins(p) {
  let out = emptyPins();
  for (let k of Object.keys(p.registry))
    out.registry[k] = p.registry[k].map((e) => ({ ...e }));
  for (let k of Object.keys(p.sources))
    out.sources[k] = { ...p.sources[k] };
  return out;
}
var isPlainObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v), ILL_FORMED_RE = /\uFFFD|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
function checkNote(note) {
  if (note.length > MAX_NOTE)
    return `longer than ${MAX_NOTE} characters`;
  if (CONTROL_RE.test(note))
    return "contains control characters";
  if (ILL_FORMED_RE.test(note))
    return "contains U+FFFD or a lone surrogate";
  return;
}
function checkText(s, max, allowEmpty = !1) {
  if (s === "" && !allowEmpty)
    return "must not be empty";
  if (s.length > max)
    return `longer than ${max} characters`;
  if (CONTROL_RE.test(s))
    return "contains control characters";
  if (ILL_FORMED_RE.test(s))
    return "contains U+FFFD or a lone surrogate";
  return;
}
var MAX_NAME = 214, MAX_VERSION = 200, MAX_REF = 2000;
function checkKeys(o, allowed, path) {
  for (let k of Object.keys(o))
    if (!allowed.includes(k))
      throw new PinFileError(`${path}[${key(k)}]: unknown key`);
}
function checkDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s))
    return !1;
  let t = new Date(s);
  return !Number.isNaN(t.getTime()) && t.toISOString() === s;
}
function parseEntry(v, path) {
  if (!isPlainObject(v))
    throw new PinFileError(`${path}: expected an object`);
  checkKeys(v, ["digest", "firstVersion", "approvedAt", "note", "opaque"], path);
  let { digest, firstVersion, approvedAt, note, opaque } = v;
  if (typeof digest !== "string" || !DIGEST_RE.test(digest))
    throw new PinFileError(`${path}.digest: expected 64 lowercase hex characters`);
  if (typeof firstVersion !== "string")
    throw new PinFileError(`${path}.firstVersion: expected a string`);
  let vWhy = checkText(firstVersion, MAX_VERSION);
  if (vWhy)
    throw new PinFileError(`${path}.firstVersion: ${vWhy}`);
  if (typeof approvedAt !== "string" || !checkDate(approvedAt))
    throw new PinFileError(`${path}.approvedAt: expected an ISO-8601 UTC timestamp`);
  let entry = { digest, firstVersion, approvedAt };
  if (note !== void 0) {
    if (typeof note !== "string")
      throw new PinFileError(`${path}.note: expected a string`);
    let why = checkNote(note);
    if (why)
      throw new PinFileError(`${path}.note: ${why}`);
    entry.note = note;
  }
  if (opaque !== void 0) {
    if (typeof opaque !== "boolean")
      throw new PinFileError(`${path}.opaque: expected a boolean`);
    entry.opaque = opaque;
  }
  return entry;
}
function parsePins(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new PinFileError(`${PIN_FILENAME}: not valid JSON`);
  }
  try {
    parseJsonc(text, { json: !0 });
  } catch (e) {
    if (e instanceof LockfileError)
      throw new PinFileError(`${PIN_FILENAME}: ${e.message}`);
    throw e;
  }
  if (!isPlainObject(raw))
    throw new PinFileError("$: expected an object");
  if (checkKeys(raw, ["version", "registry", "sources"], "$"), raw.version !== 1)
    throw new PinFileError("$.version: unsupported version, expected 1");
  let reg = raw.registry, src = raw.sources;
  if (!isPlainObject(reg))
    throw new PinFileError("$.registry: expected an object");
  if (!isPlainObject(src))
    throw new PinFileError("$.sources: expected an object");
  let out = emptyPins();
  for (let name of Object.keys(reg)) {
    let path = `registry[${key(name)}]`, nWhy = checkText(name, MAX_NAME);
    if (nWhy)
      throw new PinFileError(`${path}: package name ${nWhy}`);
    let list = reg[name];
    if (!Array.isArray(list) || list.length === 0)
      throw new PinFileError(`${path}: expected a non-empty array`);
    let seen = /* @__PURE__ */ new Set;
    out.registry[name] = list.map((item, i) => {
      let e = parseEntry(item, `${path}[${i}]`);
      if (seen.has(e.digest))
        throw new PinFileError(`${path}[${i}].digest: duplicate digest`);
      return seen.add(e.digest), e;
    });
  }
  for (let name of Object.keys(src)) {
    let path = `sources[${key(name)}]`, nWhy = checkText(name, MAX_NAME);
    if (nWhy)
      throw new PinFileError(`${path}: package name ${nWhy}`);
    let s = src[name];
    if (!isPlainObject(s))
      throw new PinFileError(`${path}: expected an object`);
    if (checkKeys(s, ["source", "ref", "contentId"], path), typeof s.source !== "string" || !SOURCE_KINDS.has(s.source))
      throw new PinFileError(`${path}.source: expected one of ${[...SOURCE_KINDS].join(", ")}`);
    if (typeof s.ref !== "string")
      throw new PinFileError(`${path}.ref: expected a string`);
    let rWhy = checkText(s.ref, MAX_REF);
    if (rWhy)
      throw new PinFileError(`${path}.ref: ${rWhy}`);
    let pin = { source: s.source, ref: s.ref }, cid = s.contentId;
    if (cid !== void 0) {
      if (typeof cid !== "string")
        throw new PinFileError(`${path}.contentId: expected a string`);
      let cWhy = checkText(cid, MAX_REF);
      if (cWhy)
        throw new PinFileError(`${path}.contentId: ${cWhy}`);
      pin.contentId = cid;
    }
    out.sources[name] = pin;
  }
  return out;
}
var cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0, sortedKeys = (o) => Object.keys(o).sort(cmp), q = JSON.stringify;
function serializePins(p) {
  let registry = sortedKeys(p.registry).map((name) => {
    let items = [...p.registry[name]].sort((a, b) => cmp(a.approvedAt, b.approvedAt) || cmp(a.digest, b.digest)).map((e) => {
      let f = [`"approvedAt": ${q(e.approvedAt)}`, `"digest": ${q(e.digest)}`, `"firstVersion": ${q(e.firstVersion)}`];
      if (e.note !== void 0)
        f.push(`"note": ${q(e.note)}`);
      if (e.opaque !== void 0)
        f.push(`"opaque": ${q(e.opaque)}`);
      return `      {
${f.map((l) => `        ${l}`).join(`,
`)}
      }`;
    });
    return `    ${q(name)}: [
${items.join(`,
`)}
    ]`;
  }), sources = sortedKeys(p.sources).map((name) => {
    let s = p.sources[name], cid = s.contentId === void 0 ? "" : `      "contentId": ${q(s.contentId)},
`;
    return `    ${q(name)}: {
${cid}      "ref": ${q(s.ref)},
      "source": ${q(s.source)}
    }`;
  }), block = (items) => items.length ? `{
${items.join(`,
`)}
  }` : "{}";
  return `{
  "registry": ${block(registry)},
  "sources": ${block(sources)},
  "version": 1
}
`;
}
function isDigestPinned(p, name, digest) {
  return has2(p.registry, name) && p.registry[name].some((e) => e.digest === digest);
}
var COMMIT_RE = /^[0-9a-f]{40}$/, sourceRef = (pkg) => pkg.source === "git" ? pkg.commit !== void 0 && COMMIT_RE.test(pkg.commit) ? pkg.commit : void 0 : pkg.integrity ?? pkg.resolved;
function isSourcePinned(p, pkg) {
  if (pkg.unpinnable !== void 0 || !has2(p.sources, pkg.name))
    return !1;
  let s = p.sources[pkg.name], ref = sourceRef(pkg);
  return ref !== void 0 && s.source === pkg.source && s.ref === ref && s.contentId === pkg.contentId;
}
function hasPin(p, name) {
  return has2(p.registry, name) || has2(p.sources, name);
}
function addPin(p, a, now, note) {
  if (note !== void 0) {
    let why = checkNote(note);
    if (why)
      throw new UsageError(`invalid note: ${why}`);
  }
  let { pkg } = a, nWhy = checkText(pkg.name, MAX_NAME);
  if (nWhy)
    throw new UsageError(`cannot pin ${clip(pkg.name)}: package name ${nWhy}`);
  let out = clonePins(p);
  if (pkg.source === "registry") {
    if (!a.fp)
      throw new UsageError(`cannot pin ${key(`${pkg.name}@${pkg.version}`)}: no fingerprint`);
    let vWhy = checkText(pkg.version, MAX_VERSION);
    if (vWhy)
      throw new UsageError(`cannot pin ${pkg.name}: version ${vWhy}`);
    if (isDigestPinned(out, pkg.name, a.fp.digest))
      return out;
    let entry = {
      digest: a.fp.digest,
      firstVersion: pkg.version,
      approvedAt: now.toISOString()
    };
    if (note !== void 0)
      entry.note = note;
    if (a.fp.opaque)
      entry.opaque = !0;
    return (out.registry[pkg.name] ??= []).push(entry), out;
  }
  if (pkg.unpinnable !== void 0)
    throw new UsageError(`cannot pin ${key(`${pkg.name}@${pkg.version}`)}: ${pkg.unpinnable}`);
  let ref = sourceRef(pkg);
  if (ref === void 0 && pkg.source === "git")
    throw new UsageError(`mutable git ref cannot be pinned: ${key(`${pkg.name}@${pkg.version}`)}`);
  if (ref === void 0)
    throw new UsageError(`cannot pin ${key(`${pkg.name}@${pkg.version}`)}: no commit, integrity or resolved URL`);
  let rWhy = checkText(ref, MAX_REF);
  if (rWhy)
    throw new UsageError(`cannot pin ${key(`${pkg.name}@${pkg.version}`)}: ref ${rWhy}`);
  let pin = { source: pkg.source, ref };
  if (pkg.contentId !== void 0) {
    let cWhy = checkText(pkg.contentId, MAX_REF);
    if (cWhy)
      throw new UsageError(`cannot pin ${key(`${pkg.name}@${pkg.version}`)}: content id ${cWhy}`);
    pin.contentId = pkg.contentId;
  }
  return out.sources[pkg.name] = pin, out;
}
function revokePins(p, name) {
  let out = clonePins(p);
  return delete out.registry[name], delete out.sources[name], out;
}

// src/core/diff.ts
var has3 = (o, k) => Object.prototype.hasOwnProperty.call(o, k), cmp2 = (a, b) => a < b ? -1 : a > b ? 1 : 0, RANK = { high: 0, warn: 1, info: 2 }, short = (d) => d.slice(0, 12), clip2 = (s) => s.length > 80 ? `${s.slice(0, 80)}...` : s;
function suffix(a) {
  let s = "";
  if (a.fp?.opaque)
    s += " · launched files unknown";
  if (a.fallback)
    s += ` · whole-tarball pin (${a.fallbackReason ?? "unknown reason"})`;
  if (a.manifestMismatch)
    s += " · registry manifest disagrees with tarball";
  if (a.pkg.source === "registry" && a.pkg.registryNote !== void 0)
    s += ` · ${clip2(a.pkg.registryNote)}`;
  return s;
}
function shadowNote(a) {
  let dirs = a.pkg.source === "file" ? a.pkg.localShadow ?? [] : [];
  if (dirs.length === 0)
    return "";
  return `; local ${dirs.length === 1 ? "directory" : "directories"} ${dirs.map((d) => quoteClip(d)).join(", ")} shadows the lockfile entry`;
}
var isScripted = (a) => a.scripted === !0 || a.fp !== void 0;
function newestPin(entries) {
  return entries.reduce((n, e) => cmp2(e.approvedAt, n.approvedAt) > 0 ? e : n);
}
function diff(input) {
  let { head, base, pins, pmApprovals, lockfilePms } = input, approvedByPm = /* @__PURE__ */ new Map;
  for (let a of pmApprovals) {
    let k = JSON.stringify([a.pm, a.name]);
    if (!approvedByPm.has(k))
      approvedByPm.set(k, a.via);
  }
  let approvalOf = (a) => {
    let pm = has3(lockfilePms, a.pkg.lockfile) ? lockfilePms[a.pkg.lockfile] : void 0;
    return pm === void 0 ? void 0 : approvedByPm.get(JSON.stringify([pm, a.pkg.name]));
  }, baseByName = /* @__PURE__ */ new Map;
  for (let b of base ?? []) {
    let l = baseByName.get(b.pkg.name);
    if (l)
      l.push(b);
    else
      baseByName.set(b.pkg.name, [b]);
  }
  let out = /* @__PURE__ */ new Map, add = (a, kind, detail, fromVersion) => {
    let f = { kind, severity: SEVERITY[kind], name: a.pkg.name, detail };
    if (f.version = a.pkg.version, fromVersion !== void 0)
      f.fromVersion = fromVersion;
    if (f.lockfile = a.pkg.lockfile, a.pkg.line !== void 0)
      f.line = a.pkg.line;
    if (a.fp) {
      if (f.digest = a.fp.digest, a.fp.opaque)
        f.opaque = !0;
    }
    let k = JSON.stringify([kind, f.name, f.version, f.digest ?? null, f.lockfile]);
    if (!out.has(k))
      out.set(k, f);
  };
  for (let a of head) {
    let { pkg } = a;
    if (pkg.source === "link" || pkg.source === "workspace")
      continue;
    if (a.incomplete !== void 0) {
      add(a, "INCOMPLETE", a.incomplete);
      continue;
    }
    if (pkg.source !== "registry") {
      if (!isSourcePinned(pins, pkg)) {
        let why = pkg.unpinnable !== void 0 ? "cannot be pinned" : has3(pins.sources, pkg.name) ? "pinned ref differs" : "not pinned", reg = pkg.registryNote === void 0 ? "" : `; ${pkg.registryNote}`;
        add(a, "UNVERIFIABLE", `${pkg.source} dependency: ${why}${shadowNote(a)}${reg}`);
      }
      continue;
    }
    if (a.scripted === !1 && !a.fp)
      continue;
    if (!a.fp) {
      add(a, "INCOMPLETE", a.scripted === "unknown" ? "could not determine install scripts" : "no fingerprint");
      continue;
    }
    let digest = a.fp.digest, sfx = suffix(a), pinned = has3(pins.registry, pkg.name) ? pins.registry[pkg.name] : void 0, baseEntries = baseByName.get(pkg.name) ?? [];
    if (pinned) {
      if (isDigestPinned(pins, pkg.name, digest))
        continue;
      let newest = newestPin(pinned);
      add(a, "CHANGED_APPROVED", `digest ${short(digest)} not in approved set (${pinned.length} approved)${sfx}`, newest.firstVersion);
      continue;
    }
    let via = approvalOf(a);
    if (via !== void 0) {
      let scriptedBase = baseEntries.filter(isScripted);
      if (base === void 0) {
        add(a, "PM_APPROVED_UNPINNED", `approved via ${clip2(via)}; no scriptkitty pin`);
        continue;
      }
      if (baseEntries.length === 0) {
        add(a, "NEW_SCRIPTED", `approved by name; not in base (via ${clip2(via)})${sfx}`);
        continue;
      }
      if (baseEntries.some((b) => b.fp?.digest === digest)) {
        add(a, "PM_APPROVED_UNPINNED", `approved via ${clip2(via)}; no scriptkitty pin`);
        continue;
      }
      let versions = [...new Set(baseEntries.map((b) => b.pkg.version))], why = scriptedBase.length === 0 ? "base had no install scripts" : `digest ${short(digest)} differs from base`;
      add(a, "CHANGED_APPROVED", `approved via ${clip2(via)}; ${why}${sfx}`, versions.length === 1 ? versions[0] : void 0);
      continue;
    }
    let scriptedBase = baseEntries.filter(isScripted);
    if (base !== void 0 && scriptedBase.length === 0)
      add(a, "NEW_SCRIPTED", `new install scripts, not approved${sfx}`);
    else if (base !== void 0 && !scriptedBase.some((b) => b.fp?.digest === digest))
      add(a, "NEW_SCRIPTED", `install code changed since base (not approved)${sfx}`);
    else
      add(a, "PENDING", `install scripts not approved${sfx}`);
  }
  let headNames = new Set(head.map((a) => a.pkg.name)), pinNames = /* @__PURE__ */ new Set([...Object.keys(pins.registry), ...Object.keys(pins.sources)]);
  for (let name of pinNames) {
    if (headNames.has(name))
      continue;
    out.set(JSON.stringify(["STALE_PIN", name]), {
      kind: "STALE_PIN",
      severity: SEVERITY.STALE_PIN,
      name,
      detail: "pinned but not present in the lockfile"
    });
  }
  return [...out.values()].sort((x, y) => RANK[x.severity] - RANK[y.severity] || cmp2(x.name, y.name) || cmp2(x.version ?? "", y.version ?? "") || cmp2(x.lockfile ?? "", y.lockfile ?? ""));
}

// src/core/hash.ts
function extractInstallScripts(manifest, hasBindingGyp = !1) {
  let out = {}, scripts = manifest.scripts ?? {};
  for (let name of SCRIPT_NAMES) {
    let text = scripts[name];
    if (typeof text === "string" && text !== "")
      out[name] = text;
  }
  if ((manifest.gypfile === !0 || hasBindingGyp) && out.install === void 0 && out.preinstall === void 0)
    out.install = "node-gyp rebuild";
  return out;
}
function computeFingerprint(scripts, files, opaque) {
  let normScripts = Object.create(null);
  for (let name of SCRIPT_NAMES) {
    let text = scripts[name];
    if (text !== void 0)
      normScripts[name] = normalizeEol(text);
  }
  let launched = Object.create(null);
  for (let [path, bytes] of Object.entries(files)) {
    let key = path.replace(/\\/g, "/");
    if (key in launched)
      throw Error(`duplicate launched path after normalization: ${key}`);
    launched[key] = bytes === void 0 ? "missing" : sha256Hex(bytes);
  }
  let digest = sha256Hex(canonicalJson({ v: 1, scripts: normScripts, launched, opaque }));
  return { hashVersion: 1, scripts: normScripts, launched, opaque, digest };
}

// src/core/launch.ts
var OPAQUE = { paths: [], opaque: !0 }, NONE = { paths: [], opaque: !1 };
function normalizePath(raw) {
  if (raw === "" || raw.includes("\\") || raw.includes(":") || raw.startsWith("/"))
    return null;
  let out = [];
  for (let part of raw.split("/")) {
    if (part === "" || part === ".")
      continue;
    if (part === "..") {
      if (out.length === 0)
        return null;
      out.pop();
    } else
      out.push(part);
  }
  if (out.length === 0 || out.includes("node_modules"))
    return null;
  return out.join("/");
}
function tokenize(s) {
  let tokens = [], cur = "", has = !1, bad = !1, quote = null, flush = () => {
    if (has)
      tokens.push({ text: cur, bad });
    cur = "", has = !1, bad = !1;
  };
  for (let ch of s)
    if (quote !== null)
      if (ch === quote)
        quote = null;
      else {
        if (quote === '"' && ch === "$")
          bad = !0;
        cur += ch;
      }
    else if (ch === '"' || ch === "'")
      quote = ch, has = !0;
    else if (ch === " " || ch === "\t")
      flush();
    else {
      if (/[$*?[\]{}~]/.test(ch))
        bad = !0;
      cur += ch, has = !0;
    }
  if (quote !== null)
    return null;
  return flush(), tokens;
}
var NODE_FLAGS = /* @__PURE__ */ new Set(["--no-warnings", "--no-deprecation", "--trace-warnings", "--enable-source-maps", "--"]), DENO_FLAGS = (f) => f === "-A" || f === "-q" || f === "--quiet" || f === "--no-check" || f.startsWith("--allow-");
function target(raw, requireExt) {
  if (raw === void 0)
    return OPAQUE;
  if (requireExt && !/\.[A-Za-z0-9]+$/.test(raw))
    return OPAQUE;
  let p = normalizePath(raw);
  return p === null ? OPAQUE : { paths: [p], opaque: !1 };
}
function skipFlags(args, i, allowed) {
  while (i < args.length && args[i].startsWith("-")) {
    if (!allowed(args[i]))
      return null;
    i++;
  }
  return i;
}
function analyzeSegment(text) {
  if (/[^\x20-\x7e\t]/.test(text))
    return OPAQUE;
  let toks = tokenize(text);
  if (toks === null)
    return OPAQUE;
  if (toks.length === 0)
    return NONE;
  if (toks.some((t) => t.bad))
    return OPAQUE;
  let [cmd, ...rest] = toks.map((t) => t.text), args = rest;
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(cmd))
    return OPAQUE;
  switch (cmd) {
    case "node":
    case "tsx":
    case "ts-node": {
      let i = skipFlags(args, 0, (f) => NODE_FLAGS.has(f));
      return i === null ? OPAQUE : target(args[i], !0);
    }
    case "sh":
    case "bash": {
      let i = skipFlags(args, 0, () => !1);
      return i === null ? OPAQUE : target(args[i], !1);
    }
    case "bun": {
      let i = args[0] === "run" ? 1 : 0, j = skipFlags(args, i, () => !1);
      return j === null ? OPAQUE : target(args[j], !0);
    }
    case "deno": {
      if (args[0] !== "run")
        return OPAQUE;
      let i = skipFlags(args, 1, DENO_FLAGS);
      return i === null ? OPAQUE : target(args[i], !0);
    }
    case "node-gyp":
    case "node-gyp-build":
      return { paths: ["binding.gyp"], opaque: !1 };
    case "echo":
    case "true":
      return NONE;
    case "exit":
      return args.length === 0 || args[0] === "0" ? NONE : OPAQUE;
  }
  return cmd.includes("/") ? target(cmd, !1) : OPAQUE;
}
function analyzeScript(text) {
  let paths = [], opaque = !1;
  for (let seg of text.split(/&&|\|\||;|&|\r?\n/)) {
    if (/[|`><]|\$\(/.test(seg)) {
      opaque = !0;
      continue;
    }
    let r = analyzeSegment(seg);
    if (paths.push(...r.paths), r.opaque)
      opaque = !0;
  }
  return { paths, opaque };
}
function launchTargets(scripts) {
  let paths = /* @__PURE__ */ new Set, opaque = !1;
  for (let name of SCRIPT_NAMES) {
    let text = scripts[name];
    if (text === void 0)
      continue;
    let r = analyzeScript(text);
    if (r.paths.forEach((p) => paths.add(p)), r.opaque)
      opaque = !0;
  }
  return { paths: [...paths].sort(), opaque };
}

// src/registry/client.ts
class RegistryError extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "RegistryError", this.code = code;
  }
}
var MAX_MANIFEST = 10485760, MAX_TARBALL = 209715200, MAX_REDIRECTS = 5, MAX_RETRY_AFTER_MS = 30000;

class Retryable extends Error {
  retryAfterMs;
  constructor(message, retryAfterMs) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}

class Semaphore {
  limit;
  active = 0;
  waiters = [];
  constructor(limit) {
    this.limit = limit;
  }
  async run(fn) {
    if (this.active >= this.limit)
      await new Promise((r) => this.waiters.push(r));
    else
      this.active++;
    try {
      return await fn();
    } finally {
      let next = this.waiters.shift();
      if (next !== void 0)
        next();
      else
        this.active--;
    }
  }
}
var NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i, decoder = /* @__PURE__ */ new TextDecoder, encoder = /* @__PURE__ */ new TextEncoder;
function describe(u) {
  return `${u.origin}${u.pathname}`;
}
function parseHttpUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new RegistryError("network", "invalid URL");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:")
    throw new RegistryError("network", `unsupported URL scheme ${u.protocol}`);
  if (u.username !== "" || u.password !== "")
    throw new RegistryError("network", `refusing URL with embedded credentials (${describe(u)})`);
  return u;
}
function isRecord(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function retryAfter(res) {
  let h = res.headers.get("retry-after");
  if (h === null || !/^\d+$/.test(h.trim()))
    return;
  return Math.min(Number(h.trim()) * 1000, MAX_RETRY_AFTER_MS);
}
async function readCapped(res, max, what, timedOut) {
  let declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max)
    throw await res.body?.cancel(), new RegistryError("network", `${what} too large (declared ${declared} bytes, limit ${max})`);
  if (res.body === null)
    return new Uint8Array(0);
  let reader = res.body.getReader(), chunks = [], total = 0;
  for (;; ) {
    let step;
    try {
      step = await reader.read();
    } catch (e) {
      if (timedOut())
        throw new Retryable(`reading ${what} timed out`);
      throw new Retryable(`error reading ${what}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (step.done)
      break;
    if (total += step.value.length, total > max)
      throw await reader.cancel(), new RegistryError("network", `${what} too large (over ${max} bytes)`);
    chunks.push(step.value);
  }
  let out = new Uint8Array(total), o = 0;
  for (let c of chunks)
    out.set(c, o), o += c.length;
  return out;
}
function createRegistryClient(cfg, opts = {}) {
  let doFetch = opts.fetch ?? globalThis.fetch, retries = opts.retries ?? 3, sem = new Semaphore(Math.max(1, opts.concurrency ?? 8)), sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))), maxManifest = opts.maxManifestBytes ?? MAX_MANIFEST, maxTarball = opts.maxTarballBytes ?? MAX_TARBALL, cache = opts.cache, headerTimeout = opts.timeoutMs ?? 30000, totalTimeout = opts.totalTimeoutMs ?? 120000;
  async function attempt(name, start, max, what) {
    let ctl = new AbortController, timedOut = !1, abort = () => {
      timedOut = !0, ctl.abort();
    }, total = setTimeout(abort, totalTimeout), headerTimer;
    try {
      return await attemptInner(name, start, max, what, ctl.signal, () => timedOut, (on) => {
        clearTimeout(headerTimer), headerTimer = on ? setTimeout(abort, headerTimeout) : void 0;
      });
    } finally {
      clearTimeout(total), clearTimeout(headerTimer);
    }
  }
  async function attemptInner(name, start, max, what, signal, timedOut, headerWatch) {
    let registryOrigin = parseHttpUrl(cfg.registryFor(name)).origin, cur = start;
    for (let hop = 0;; hop++) {
      let headers = { accept: "*/*" };
      if (cur.origin === registryOrigin) {
        let auth = cfg.authHeaderFor(cur.href);
        if (auth !== void 0)
          headers.authorization = auth;
      }
      let res;
      try {
        headerWatch(!0), res = await doFetch(cur.href, { headers, redirect: "manual", signal }), headerWatch(!1);
      } catch (e) {
        if (headerWatch(!1), timedOut())
          throw new Retryable(`request to ${describe(cur)} timed out`);
        throw new Retryable(`request to ${describe(cur)} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      let s = res.status;
      if (s >= 300 && s < 400 && s !== 304) {
        let loc = res.headers.get("location");
        if (await res.body?.cancel(), loc === null)
          throw new RegistryError("network", `redirect without location from ${describe(cur)}`);
        if (hop >= MAX_REDIRECTS)
          throw new RegistryError("network", `too many redirects fetching ${describe(start)}`);
        let next;
        try {
          next = new URL(loc, cur);
        } catch {
          throw new RegistryError("network", `invalid redirect from ${describe(cur)}`);
        }
        cur = parseHttpUrl(next.href);
        continue;
      }
      if (s === 200)
        return readCapped(res, max, what, timedOut);
      if (await res.body?.cancel(), s === 401 || s === 403) {
        let hint = cfg.missingEnv.length > 0 ? `; unset environment variables: ${cfg.missingEnv.join(", ")}` : "";
        throw new RegistryError("auth", `${s} from ${describe(cur)}${hint}`);
      }
      if (s === 404)
        throw new RegistryError("not-found", `404 from ${describe(cur)}`);
      if (s === 429 || s >= 500)
        throw new Retryable(`${s} from ${describe(cur)}`, retryAfter(res));
      throw new RegistryError("network", `unexpected status ${s} from ${describe(cur)}`);
    }
  }
  function fetchBytes(name, url, max, what) {
    return sem.run(async () => {
      let u = parseHttpUrl(url);
      for (let n = 0;; n++)
        try {
          return await attempt(name, u, max, what);
        } catch (e) {
          if (!(e instanceof Retryable))
            throw e;
          if (n >= retries)
            throw new RegistryError("network", `${e.message} (gave up after ${n + 1} attempts)`);
          await sleep(e.retryAfterMs ?? 200 * 2 ** n);
        }
    });
  }
  async function cacheGet(key) {
    try {
      return await cache?.get(key);
    } catch {
      return;
    }
  }
  async function cachePut(key, data) {
    try {
      await cache?.put(key, data);
    } catch {}
  }
  function parseManifest(bytes, name, version) {
    let j;
    try {
      j = JSON.parse(decoder.decode(bytes));
    } catch {
      return;
    }
    if (!isRecord(j) || j.name !== name || j.version !== version)
      return;
    let m = { name, version }, sc = j.scripts;
    if (isRecord(sc)) {
      let scripts = {};
      for (let [k, v] of Object.entries(sc))
        if (typeof v === "string")
          scripts[k] = v;
      m.scripts = scripts;
    }
    if (typeof j.gypfile === "boolean")
      m.gypfile = j.gypfile;
    if (j.hasInstallScript === !0)
      m.hasInstallScript = !0;
    let d = j.dist;
    if (isRecord(d) && typeof d.tarball === "string") {
      if (m.dist = { tarball: d.tarball }, typeof d.integrity === "string")
        m.dist.integrity = d.integrity;
    }
    return m;
  }
  return {
    registryFor: (name) => cfg.registryFor(name),
    async manifest(name, version) {
      if (!NAME_RE.test(name) || name.length > 214 || version === "" || /[/\\]|\.\./.test(version))
        throw new RegistryError("not-found", "invalid package name or version");
      let registry = cfg.registryFor(name), key = `${registry}|${name}|${version}`, cached = await cacheGet(key);
      if (cached !== void 0) {
        let m = parseManifest(cached, name, version);
        if (m !== void 0)
          return m;
      }
      if (opts.offline === !0)
        throw new RegistryError("offline", `${name}@${version} is not in the cache and offline mode is on`);
      let url = `${registry}${encodeURIComponent(name).replace(/^%40/, "@")}/${encodeURIComponent(version)}`, bytes = await fetchBytes(name, url, maxManifest, `manifest for ${name}@${version}`), m = parseManifest(bytes, name, version);
      if (m === void 0)
        throw new RegistryError("not-found", `registry returned no manifest for ${name}@${version}`);
      return await cachePut(key, encoder.encode(JSON.stringify(m))), m;
    },
    async tarball(name, url, integrity) {
      if (integrity === void 0 || integrity === "")
        throw new RegistryError("integrity", "no integrity available");
      if (sriConflict(integrity))
        throw new RegistryError("integrity", "integrity carries more than one digest for one algorithm");
      if (!hasSri(integrity))
        throw new RegistryError("integrity", `integrity is not a plain SRI: ${sriProblem(integrity) ?? "unsupported"}`);
      let cached = await cacheGet(integrity);
      if (cached !== void 0 && verifySri(cached, integrity))
        return cached;
      if (opts.offline === !0)
        throw new RegistryError("offline", `tarball for ${name} is not in the cache and offline mode is on`);
      let bytes = await fetchBytes(name, url, maxTarball, `tarball for ${name}`);
      if (!verifySri(bytes, integrity))
        throw new RegistryError("integrity", `integrity mismatch for ${name}`);
      return await cachePut(integrity, bytes), bytes;
    }
  };
}

// src/registry/tar.ts
import { constants as bufferConstants } from "node:buffer";
import { gunzipSync } from "node:zlib";

class TarError extends Error {
  constructor(message) {
    super(message);
    this.name = "TarError";
  }
}
var DEFAULT_LIMITS = {
  maxEntryBytes: 10485760,
  maxTotalBytes: 209715200,
  maxEntries: 20000
}, BLOCK = 512, MAX_META = 1048576, PAX_KEYS = /* @__PURE__ */ new Set(["path", "size", "mtime", "atime", "ctime", "uid", "gid", "uname", "gname", "comment"]), latin1 = (b) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("latin1");
function strField(h, off, len, what) {
  let f = h.subarray(off, off + len), end = f.indexOf(0);
  if (end < 0)
    end = f.length;
  for (let i = 0;i < end; i++)
    if (f[i] < 32 || f[i] > 126)
      throw new TarError(`non-printable byte in ${what}`);
  for (let i = end;i < f.length; i++)
    if (f[i] !== 0)
      throw new TarError(`non-canonical ${what} field`);
  return latin1(f.subarray(0, end));
}
function numField(h, off, len, what, needDigits) {
  let m = (needDigits ? /^ *([0-7]+)[\0 ]+$/ : /^ *([0-7]*)[\0 ]+$/).exec(latin1(h.subarray(off, off + len)));
  if (m === null)
    throw new TarError(`non-canonical ${what} field`);
  return m[1] === "" ? 0n : BigInt("0o" + m[1]);
}
function isZero(b) {
  for (let x of b)
    if (x !== 0)
      return !1;
  return !0;
}
function checkHeader(h) {
  if (latin1(h.subarray(257, 265)) !== "ustar\x0000")
    throw new TarError("unsupported header magic");
  for (let [off, len, what] of [[100, 8, "mode"], [108, 8, "uid"], [116, 8, "gid"], [136, 12, "mtime"], [329, 8, "devmajor"], [337, 8, "devminor"]])
    numField(h, off, len, what, !1);
  if (strField(h, 265, 32, "uname"), strField(h, 297, 32, "gname"), !isZero(h.subarray(500, 512)))
    throw new TarError("non-zero header padding");
  let sum = numField(h, 148, 8, "checksum", !0), calc = 0;
  for (let i = 0;i < BLOCK; i++)
    calc += i >= 148 && i < 156 ? 32 : h[i];
  if (BigInt(calc) !== sum)
    throw new TarError("header checksum mismatch");
  return numField(h, 124, 12, "size", !0);
}
function parsePax(data) {
  let out = {}, pos = 0;
  while (pos < data.length) {
    let sp = data.indexOf(32, pos);
    if (sp < 0)
      throw new TarError("bad pax record");
    let lenStr = latin1(data.subarray(pos, sp));
    if (!/^[1-9][0-9]{0,8}$/.test(lenStr))
      throw new TarError("bad pax record length");
    let len = parseInt(lenStr, 10);
    if (len < sp - pos + 4 || pos + len > data.length)
      throw new TarError("bad pax record length");
    if (data[pos + len - 1] !== 10)
      throw new TarError("pax record not newline-terminated");
    for (let i = pos;i < pos + len - 1; i++)
      if (data[i] < 32 || data[i] > 126)
        throw new TarError("non-printable byte in pax record");
    let rec = latin1(data.subarray(sp + 1, pos + len - 1)), eq = rec.indexOf("=");
    if (eq < 1)
      throw new TarError("bad pax record");
    let key = rec.slice(0, eq), val = rec.slice(eq + 1);
    if (!/^[A-Za-z0-9._]+$/.test(key))
      throw new TarError("bad pax key");
    if (key === "path")
      out.path = val;
    else if (key === "size") {
      if (!/^[0-9]{1,15}$/.test(val))
        throw new TarError("bad pax size");
      out.size = parseInt(val, 10);
    } else if (!PAX_KEYS.has(key) && !key.startsWith("SCHILY.") && !key.startsWith("LIBARCHIVE."))
      throw new TarError(`unsupported pax key: ${key}`);
    pos += len;
  }
  return out;
}
var SEG = /^[\x20-\x7e]+$/;
function canonical(raw, isDir) {
  if (raw === "")
    throw new TarError("empty path");
  let segs = raw.split("/"), first = segs.shift(), bad = (s) => !SEG.test(s) || s.includes("\\") || s.replace(/[. ]+$/, "") === "", bad83 = (s) => /~[0-9]/.test(s) || s.includes(":");
  if (bad(first))
    throw new TarError(`non-canonical path: ${JSON.stringify(raw)}`);
  if (isDir && segs.length > 0 && segs[segs.length - 1] === "")
    segs.pop();
  if (segs.length === 0 && !isDir)
    throw new TarError(`non-canonical path: ${JSON.stringify(raw)}`);
  if (segs.some((x) => bad(x) || bad83(x)))
    throw new TarError(`non-canonical path: ${JSON.stringify(raw)}`);
  return segs.join("/");
}
var fold = (p) => p.toLowerCase().split("/").map((s) => s.replace(/[. ]+$/, "")).join("/");
function readTarGz(gz, wanted, limits = DEFAULT_LIMITS) {
  for (let w of wanted)
    if (/(^|\/)\.(npm|git)ignore$/.test(fold(w)))
      throw new TarError(`wanted path is an ignore file: ${w}`);
  let maxEntries = limits.maxEntries ?? DEFAULT_LIMITS.maxEntries, buf;
  try {
    buf = gunzipSync(gz, {
      maxOutputLength: Math.max(1, Math.min(2 * limits.maxTotalBytes + 1048576, bufferConstants.MAX_LENGTH))
    });
  } catch (e) {
    throw new TarError(`gunzip failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  let out = /* @__PURE__ */ new Map, files = /* @__PURE__ */ new Set, dirs = /* @__PURE__ */ new Set, pos = 0, total = 0, count = 0, pending = null;
  while (pos < buf.length) {
    if (buf.length - pos < BLOCK) {
      if (isZero(buf.subarray(pos)))
        break;
      throw new TarError("truncated header");
    }
    let h = buf.subarray(pos, pos + BLOCK);
    if (isZero(h)) {
      if (!isZero(buf.subarray(pos)))
        throw new TarError("data after end of archive");
      break;
    }
    if (++count > maxEntries)
      throw new TarError("too many entries");
    if (latin1(h.subarray(257, 265)) !== "ustar\x0000")
      throw new TarError("unsupported header magic");
    let hdrSize = checkHeader(h), type = String.fromCharCode(h[156]), isMeta = type === "x", isFile = type === "0" || type === "\x00" || type === "7", isDir = type === "5";
    if (!isMeta && !isFile && !isDir)
      throw new TarError(`unsupported entry type ${JSON.stringify(type)}`);
    let size;
    if (isMeta) {
      if (pending !== null)
        throw new TarError("more than one pax header for an entry");
      if (hdrSize <= 0n || hdrSize > BigInt(MAX_META))
        throw new TarError("invalid metadata entry size");
      size = Number(hdrSize);
    } else {
      if (pending?.size !== void 0 && BigInt(pending.size) !== hdrSize)
        throw new TarError("pax size differs from header size");
      if (hdrSize > BigInt(limits.maxEntryBytes))
        throw new TarError("entry exceeds maxEntryBytes");
      if (isDir && hdrSize !== 0n)
        throw new TarError("directory with non-zero size");
      size = Number(hdrSize);
    }
    if (total += size, total > limits.maxTotalBytes)
      throw new TarError("archive exceeds maxTotalBytes");
    let dataStart = pos + BLOCK;
    if (dataStart + size > buf.length)
      throw new TarError("truncated entry data");
    let data = buf.subarray(dataStart, dataStart + size);
    if (pos = dataStart + Math.ceil(size / BLOCK) * BLOCK, strField(h, 157, 100, "linkname") !== "")
      throw new TarError("link name on file, directory or pax header");
    let name = strField(h, 0, 100, "name");
    if (name === "")
      throw new TarError("empty entry name");
    let prefix = strField(h, 345, 155, "prefix");
    if (prefix !== "")
      name = `${prefix}/${name}`;
    if (isMeta) {
      pending = parsePax(data);
      continue;
    }
    let raw = pending?.path ?? name;
    if (pending = null, isDir) {
      let d = canonical(raw, !0);
      if (d !== "")
        dirs.add(fold(d));
      continue;
    }
    if (raw.endsWith("/"))
      throw new TarError("file name ends with slash");
    let path = canonical(raw, !1), key = fold(path);
    if (files.has(key))
      throw new TarError(`duplicate or colliding path: ${JSON.stringify(path)}`);
    if (files.add(key), wanted.has(path))
      out.set(path, data.slice());
  }
  if (pending !== null)
    throw new TarError("metadata entry without a following entry");
  let parents = /* @__PURE__ */ new Set;
  for (let k of [...files, ...dirs])
    for (let i = k.indexOf("/");i >= 0; i = k.indexOf("/", i + 1))
      parents.add(k.slice(0, i));
  for (let k of files)
    if (dirs.has(k) || parents.has(k))
      throw new TarError("path is both file and directory");
  return out;
}

// src/core/fingerprinter.ts
var TARBALL_KEY = "<tarball>", decoder2 = /* @__PURE__ */ new TextDecoder, isHttpUrl = (s) => s !== void 0 && /^https?:\/\//i.test(s), nonEmpty = (s) => s === void 0 || s === "" ? void 0 : s, hasScripts = (s) => Object.keys(s).length > 0, scriptsKey = (s) => canonicalJson(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, normalizeEol(v)])));
function isRecord2(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function tarballScripts(raw, hasBindingGyp) {
  if (raw === void 0)
    return { reason: "package.json missing from tarball" };
  let j;
  try {
    j = JSON.parse(decoder2.decode(raw));
  } catch {
    return { reason: "package.json is not valid JSON" };
  }
  if (!isRecord2(j))
    return { reason: "package.json is not an object" };
  let manifestLike = {};
  if (isRecord2(j.scripts))
    manifestLike.scripts = j.scripts;
  if (j.gypfile === !0)
    manifestLike.gypfile = !0;
  return { scripts: extractInstallScripts(manifestLike, hasBindingGyp) };
}
function fallback(pkg, tgz, scripts, reason, mismatch) {
  return {
    pkg,
    scripted: !0,
    fp: computeFingerprint(scripts, { [TARBALL_KEY]: tgz }, !0),
    fallback: "tarball",
    fallbackReason: reason,
    ...mismatch ? { manifestMismatch: !0 } : {}
  };
}
var tarReason = (e) => `tar: ${e.message}`;
function fingerprintTarball(pkg, tgz, manifest) {
  let pass1;
  try {
    pass1 = readTarGz(tgz, /* @__PURE__ */ new Set(["package.json", "binding.gyp"]));
  } catch (e) {
    if (e instanceof TarError)
      return fallback(pkg, tgz, {}, tarReason(e), !1);
    throw e;
  }
  let parsed = tarballScripts(pass1.get("package.json"), pass1.has("binding.gyp"));
  if ("reason" in parsed)
    return fallback(pkg, tgz, {}, parsed.reason, !1);
  let { scripts } = parsed, mismatch = manifest !== void 0 && scriptsKey(extractInstallScripts(manifest)) !== scriptsKey(scripts);
  if (!hasScripts(scripts))
    return { pkg, scripted: !1, ...mismatch ? { manifestMismatch: !0 } : {} };
  let targets = launchTargets(scripts), files = /* @__PURE__ */ new Map;
  if (targets.paths.length > 0)
    try {
      files = readTarGz(tgz, new Set(targets.paths));
    } catch (e) {
      if (e instanceof TarError)
        return fallback(pkg, tgz, scripts, tarReason(e), mismatch);
      throw e;
    }
  let absent = targets.paths.filter((p) => !files.has(p));
  if (absent.length > 0)
    return fallback(pkg, tgz, scripts, `launched file not in tarball: ${absent.join(", ")}`, mismatch);
  let launched = Object.fromEntries(targets.paths.map((p) => [p, files.get(p)]));
  if (targets.opaque || targets.paths.includes("binding.gyp"))
    launched[TARBALL_KEY] = tgz;
  return {
    pkg,
    scripted: !0,
    fp: computeFingerprint(scripts, launched, targets.opaque),
    ...mismatch ? { manifestMismatch: !0 } : {}
  };
}
function sriMap(sri) {
  let out = /* @__PURE__ */ new Map;
  for (let t of sri.split(/\s+/).filter((x) => x !== "")) {
    let dash = t.indexOf("-");
    if (dash < 1)
      return;
    let algo = t.slice(0, dash).toLowerCase(), digest = t.slice(dash + 1).split("?")[0];
    if (digest === "" || out.has(algo))
      return;
    out.set(algo, digest);
  }
  return out.size === 0 ? void 0 : out;
}
function integritiesAgree(lock, manifest) {
  if (!hasSri(lock) || !hasSri(manifest))
    return !1;
  let l = sriMap(lock), m = sriMap(manifest);
  if (l === void 0 || m === void 0)
    return !1;
  for (let [algo, digest] of l)
    if (m.get(algo) !== digest)
      return !1;
  return !0;
}
function urlPath(u) {
  if (u === void 0)
    return;
  try {
    return new URL(u).pathname;
  } catch {
    return;
  }
}
async function analyzePackage(pkg, client, opts = {}) {
  if (pkg.source !== "registry")
    return { pkg, scripted: "unknown" };
  let deep = opts.deep === !0;
  if (!deep && pkg.hasInstallScript === !1)
    return { pkg, scripted: !1 };
  try {
    let lockUrl = isHttpUrl(pkg.resolved) ? pkg.resolved : void 0, lockIntegrity = nonEmpty(pkg.integrity), manifest, forcedMismatch = !1;
    if (!deep && pkg.hasInstallScript === "unknown") {
      manifest = await client.manifest(pkg.name, pkg.version);
      let mi = nonEmpty(manifest.dist?.integrity);
      if (lockUrl === void 0 && lockIntegrity === void 0)
        forcedMismatch = !1;
      else {
        let mp = urlPath(manifest.dist?.tarball), lp = urlPath(lockUrl);
        forcedMismatch = !(lockIntegrity !== void 0 && mi !== void 0 && integritiesAgree(lockIntegrity, mi) && (lockUrl === void 0 || lp !== void 0 && mp !== void 0 && lp === mp));
      }
      if (!forcedMismatch && !hasScripts(extractInstallScripts(manifest)) && manifest.gypfile !== !0 && manifest.hasInstallScript !== !0)
        return { pkg, scripted: !1 };
    } else if (lockUrl === void 0 || lockIntegrity === void 0)
      manifest = await client.manifest(pkg.name, pkg.version);
    let integrity = lockIntegrity ?? nonEmpty(manifest?.dist?.integrity);
    if (integrity === void 0)
      throw new RegistryError("integrity", "no integrity available");
    let url = lockUrl ?? manifest?.dist?.tarball;
    if (url === void 0)
      throw new RegistryError("not-found", `no tarball URL for ${pkg.name}@${pkg.version}`);
    let tgz = await client.tarball(pkg.name, url, integrity), a = fingerprintTarball(pkg, tgz, manifest);
    return forcedMismatch ? { ...a, manifestMismatch: !0 } : a;
  } catch (e) {
    if (e instanceof RegistryError)
      return { pkg, scripted: pkg.hasInstallScript, incomplete: `${e.code}: ${e.message}` };
    throw e;
  }
}
async function analyzeAll(pkgs, client, filter, opts = {}) {
  let jobs = /* @__PURE__ */ new Map, kept = pkgs.filter(filter), work = kept.map((p) => {
    let key = `${p.source}|${p.name}@${p.version}|${nonEmpty(p.integrity) ?? nonEmpty(p.resolved) ?? ""}|${String(p.hasInstallScript)}`, job = jobs.get(key);
    if (job === void 0)
      job = analyzePackage(p, client, opts), jobs.set(key, job);
    return job;
  });
  return (await Promise.all(work)).map((a, i) => a.pkg === kept[i] ? a : { ...a, pkg: kept[i] });
}

// src/core/engine.ts
var has4 = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
async function loadHead(o) {
  let found = await detectLockfiles(o.head, o.headExists);
  if (o.lockfile !== void 0) {
    let want = o.lockfile, all = found.map((l) => l.path);
    if (found = found.filter((l) => l.path === want), found.length === 0)
      throw new UsageError(`lockfile ${quoteClip(want)} not found; detected: ${all.map((p) => quoteClip(p)).join(", ")}`);
  }
  let pkgs = await applyInstallRedirects(await resolveEffectiveRegistries(await resolveLocalShadows(await parseAll(found, o.head), o.head), found, o.head, o.client, o.machine, o.base ?? o.head), found, o.head, o.machine), approvals = await readApprovals(pmsOf(found), o.head, found.map((l) => l.path)), pinText = await o.head(PIN_FILENAME), pins = pinText === void 0 ? emptyPins() : parsePins(pinText);
  return { lockfiles: found.map(({ path, adapter }) => ({ path, adapter })), pkgs, approvals, pins };
}
async function parseAll(found, read) {
  let out = [];
  for (let l of found) {
    let pkgs = l.adapter.parse(l.content, l.path);
    out.push(...l.adapter.refine === void 0 ? pkgs : await l.adapter.refine(pkgs, read, l.path));
  }
  return out;
}
function fold2(s) {
  let t = s.replace(/\p{Default_Ignorable_Code_Point}/gu, "").normalize("NFC").toUpperCase().toLowerCase().normalize("NFC"), e = t.length;
  while (e > 0 && (t[e - 1] === "." || t[e - 1] === " "))
    e--;
  return t.slice(0, e);
}
var PACKAGE_JSON = "package.json", SHORT_NAME = /~[0-9]/, MAX_SHADOW_DIR = 4096;
async function resolveLocalShadows(pkgs, read) {
  let list = read.list, listings = /* @__PURE__ */ new Map, listing = (rel) => {
    let l = listings.get(rel);
    if (l === void 0)
      l = list(rel).then((entries) => {
        if (entries === void 0)
          return;
        let byFold = /* @__PURE__ */ new Map;
        for (let e of entries) {
          let k = fold2(e.name), same = byFold.get(k);
          if (same === void 0)
            byFold.set(k, [e]);
          else
            same.push(e);
        }
        return byFold;
      }, (e) => {
        if (e instanceof UsageError)
          return "refused";
        throw e;
      }), listings.set(rel, l);
    return l;
  }, walk = async (rel, segs, i) => {
    let entries = await listing(rel);
    if (entries === "refused")
      return !0;
    if (entries === void 0)
      return !1;
    if (i === segs.length)
      return entries.has(PACKAGE_JSON);
    for (let e of entries.get(fold2(segs[i])) ?? []) {
      if (e.kind === "file")
        continue;
      if (e.kind === "other")
        return !0;
      if (await walk(rel === "" ? e.name : `${rel}/${e.name}`, segs, i + 1))
        return !0;
    }
    return !1;
  }, shadowed = async (lockfile, dir) => {
    if (dir.length > MAX_SHADOW_DIR || SHORT_NAME.test(dir))
      return !0;
    let rel = path5.posix.join(path5.posix.dirname(lockfile), dir);
    if (dir.includes("\\") || dir.includes("\x00") || path5.posix.isAbsolute(dir) || rel === ".." || rel.startsWith("../"))
      return !0;
    if (list === void 0)
      return !0;
    let segs = rel === "." ? [] : rel.split("/");
    if (segs.some((g) => fold2(g) === ""))
      return !0;
    return walk("", segs, 0);
  };
  return Promise.all(pkgs.map(async (pkg) => {
    if (pkg.localShadow === void 0)
      return pkg;
    let hits = [];
    for (let dir of pkg.localShadow)
      if (await shadowed(pkg.lockfile, dir))
        hits.push(dir);
    if (hits.length === 0) {
      let plain = { ...pkg };
      return delete plain.localShadow, plain;
    }
    let file = {
      name: pkg.name,
      version: pkg.version,
      source: "file",
      resolved: `file:${hits[0]}`,
      hasInstallScript: "unknown",
      lockfile: pkg.lockfile,
      localShadow: hits
    };
    if (pkg.line !== void 0)
      file.line = pkg.line;
    return file;
  }));
}
var NPMJS_ORIGIN = "https://registry.npmjs.org", originOf = (u) => {
  if (u === void 0)
    return;
  try {
    let o = new URL(u);
    return o.protocol === "https:" || o.protocol === "http:" ? o.origin : void 0;
  } catch {
    return;
  }
}, originsOf = (...urls) => new Set(urls.map(originOf).filter((o) => o !== void 0));
function checkNpmUrl(pkg, npmHead, npmTrusted, ours) {
  let url = pkg.resolved;
  if (url === void 0)
    return pkg;
  let fail = (note) => ({ ...pkg, source: "tarball", registryNote: pkg.registryNote === void 0 ? note : `${pkg.registryNote}; ${note}` }), parsed = npmParseUrl(url);
  if (parsed === void 0)
    return fail("npm cannot read its lockfile URL");
  let registry = npmHead("");
  if (registry === void 0)
    return fail("cannot tell which registry npm rewrites its lockfile URL to");
  let moved = npmHostedGit(`${registry.slice(0, -1)}${parsed.pathname}${parsed.searchParams.toString()}`);
  if (moved === NPM_THROWS)
    return fail("npm rewrites its lockfile URL to its registry, which npm cannot read");
  if (moved !== void 0)
    return fail("npm rewrites its lockfile URL to its registry, which npm reads as a git repository");
  let at = originOf(url), trusted = npmTrusted(pkg.name);
  if (at !== void 0 && originsOf(NPMJS_ORIGIN, trusted, ours).has(at))
    return pkg;
  let where = at === void 0 ? "its lockfile URL is not a plain http(s) URL" : `its lockfile URL is on ${quoteClip(at)}`;
  return fail(trusted === void 0 ? `${where}; cannot tell which registry npm is configured with` : `${where}, not on the registry npm is configured with (${quoteClip(trusted)})`);
}
var WEAK_INTEGRITY = "weak integrity: the package manager may accept a stronger digest from the registry", WEAK_UNPINNABLE = "its integrity has no sha512 digest and no tarball URL in the lockfile, so no pin holds it; use a version with a sha512 integrity, or a lockfile that records the tarball URL (npm: `resolved`)", hasSha512 = (sri) => sri.split(/[ \t\n\r\f\v]+/).some((t) => t.startsWith("sha512-")), SRI_ONLY = /* @__PURE__ */ new Set(["npm", "pnpm", "yarn-classic"]);
async function resolveEffectiveRegistries(pkgs, lockfiles, read, client, machine, trusted = read) {
  let pmOf = new Map(lockfiles.map((l) => [l.path, l.adapter.pm])), trustedNpm, npmTrusted = () => trustedNpm ??= trusted === read ? lookup("npm") : pmRegistryFor("npm", trusted, machine), lookups = /* @__PURE__ */ new Map, lookup = (pm) => {
    let l = lookups.get(pm);
    if (l === void 0)
      l = pmRegistryFor(pm, read, machine), lookups.set(pm, l);
    return l;
  };
  return Promise.all(pkgs.map(async (pkg) => {
    if (pkg.source !== "registry")
      return pkg;
    let pm = pmOf.get(pkg.lockfile), conflict = conflictingAlgo(pkg.integrity);
    if (conflict !== void 0)
      return {
        ...pkg,
        source: "tarball",
        registryNote: `its integrity carries more than one ${conflict} digest: the package manager accepts any of them, so it pins no bytes`
      };
    if (pkg.integrity !== void 0 && pkg.integrity.trim() !== "" && !hasSri(pkg.integrity))
      return {
        ...pkg,
        source: "tarball",
        registryNote: `its integrity has ${sriProblem(pkg.integrity) ?? "no SRI"}: the package manager may check a digest scriptkitty does not, so it pins no bytes`
      };
    if (pm !== void 0 && hasSri(pkg.integrity) && pkg.resolved === void 0 && !hasSha512(pkg.integrity))
      return { ...pkg, source: "tarball", registryNote: WEAK_INTEGRITY, unpinnable: WEAK_UNPINNABLE };
    if (pm === "npm" && hasSri(pkg.integrity))
      return checkNpmUrl(pkg, await lookup(pm), await npmTrusted(), client.registryFor(pkg.name));
    if (pm === void 0 || hasSri(pkg.integrity))
      return pkg;
    if (SRI_ONLY.has(pm))
      return { ...pkg, source: "tarball", registryNote: `no SRI integrity in the lockfile: ${pm} may fetch it from any registry its config names` };
    let ours = client.registryFor(pkg.name), theirs = (await lookup(pm))(pkg.name), note, resolved = pkg.resolved;
    if (pkg.resolved === void 0) {
      if (theirs !== void 0 && sameRegistry(theirs, ours))
        return pkg;
      if (theirs !== void 0)
        resolved = pmTarballUrl(pm, theirs, pkg.name, pkg.version);
      note = theirs === void 0 ? `cannot tell which registry ${pm} fetches it from` : `${pm} fetches it from ${quoteClip(theirs)}, not from the registry scriptkitty checks (${quoteClip(ours)})`;
    } else {
      if (theirs !== void 0 && underRegistry(pkg.resolved, theirs, ours))
        return pkg;
      note = `its lockfile URL is not under the registry both ${pm} and scriptkitty use`;
    }
    let out = { ...pkg, source: "tarball", registryNote: note };
    if (resolved === void 0)
      delete out.resolved;
    else
      out.resolved = resolved;
    return out;
  }));
}
async function applyInstallRedirects(pkgs, lockfiles, read, machine) {
  let why = /* @__PURE__ */ new Map;
  for (let l of lockfiles)
    why.set(l.path, await pmInstallRedirect(l.adapter.pm, read, machine));
  return pkgs.map((pkg) => {
    let note = why.get(pkg.lockfile);
    if (note === void 0 || pkg.source === "workspace" || pkg.source === "link")
      return pkg;
    let out = { ...pkg, unpinnable: note, registryNote: pkg.registryNote === void 0 ? note : `${pkg.registryNote}; ${note}` };
    if (out.source === "registry")
      out.source = "tarball";
    return out;
  });
}
var BERRY_COMPARE_LIMITS = { filesPerDir: 2000, files: 20000, bytes: 1073741824 };
function berryComparer(head, base) {
  let used = { files: 0, bytes: 0 }, hash = async (r, rel) => {
    try {
      return await r.digest(rel);
    } catch (e) {
      if (!(e instanceof UsageError))
        throw e;
      return { cannot: e.message };
    }
  }, file = async (rel) => {
    if (head.digest === void 0 || base.digest === void 0)
      return { cannot: "a tree cannot hash files" };
    if (++used.files > BERRY_COMPARE_LIMITS.files)
      return { cannot: "too many files to compare" };
    let h = await hash(head, rel), b = await hash(base, rel);
    if (h !== void 0 && "cannot" in h)
      return h;
    if (b !== void 0 && "cannot" in b)
      return b;
    if (h === void 0 || b === void 0)
      return h === b ? "same" : "differs";
    if (used.bytes += h.size + b.size, used.bytes > BERRY_COMPARE_LIMITS.bytes)
      return { cannot: "too many bytes to compare" };
    return h.sha256 === b.sha256 && h.size === b.size ? "same" : "differs";
  }, walk = async (r, dir) => {
    let out = [], stack = [""];
    while (stack.length > 0) {
      let sub = stack.pop(), ents = await listNames(r, sub === "" ? dir : `${dir}/${sub}`);
      if (ents === "unknown")
        return { cannot: "cannot list it" };
      for (let e of ents) {
        let rel = sub === "" ? e.name : `${sub}/${e.name}`;
        if (e.kind === "other")
          return { cannot: `${quoteClip(rel)} is not a regular file` };
        if (e.kind === "dir")
          stack.push(rel);
        else
          out.push(rel);
        if (out.length + stack.length > BERRY_COMPARE_LIMITS.filesPerDir)
          return { cannot: "too many files to compare" };
      }
    }
    return out.sort();
  };
  return { file, dir: async (rel) => {
    let h = await walk(head, rel);
    if (!Array.isArray(h))
      return h;
    let b = await walk(base, rel);
    if (!Array.isArray(b))
      return b;
    if (h.length !== b.length || h.some((x, i) => x !== b[i]))
      return "differs";
    for (let f of h) {
      let c = await file(`${rel}/${f}`);
      if (c !== "same")
        return c;
    }
    return "same";
  }, link: async (rel) => {
    if (head.linkTarget === void 0 || base.linkTarget === void 0)
      return { cannot: "a tree cannot read links" };
    if (++used.files > BERRY_COMPARE_LIMITS.files)
      return { cannot: "too many files to compare" };
    try {
      return await head.linkTarget(rel) === await base.linkTarget(rel) ? "same" : "differs";
    } catch (e) {
      if (!(e instanceof UsageError))
        throw e;
      return { cannot: e.message };
    }
  }, tick: () => ++used.files <= BERRY_COMPARE_LIMITS.files };
}
var ZIP_NAME = /^(.+)-[A-Za-z0-9]+\.zip$/, VIRTUAL_SLUG = /^(.+)-virtual-[0-9a-f]{10}$/;
function berrySlugOwners(pkgs) {
  let bySlug = /* @__PURE__ */ new Map, byIdent = /* @__PURE__ */ new Map, push = (m, k, p) => {
    let l = m.get(k);
    if (l === void 0)
      m.set(k, [p]);
    else if (!l.includes(p))
      l.push(p);
  };
  for (let p of pkgs) {
    for (let s of p.berryLocator === void 0 ? [] : berryCacheSlugs(p.berryLocator))
      push(bySlug, s, p);
    push(byIdent, p.name.replace("/", "-"), p);
  }
  return (slug) => {
    if (slug === void 0)
      return [];
    let exact = bySlug.get(slug);
    if (exact !== void 0)
      return exact;
    let v = VIRTUAL_SLUG.exec(slug);
    return (v !== null ? byIdent.get(v[1]) : void 0) ?? [];
  };
}
async function applyBerryCache(pkgs, lockfiles, read, baseRead) {
  let berry = new Set(lockfiles.filter((l) => l.adapter.pm === "yarn-berry").map((l) => l.path));
  if (berry.size === 0)
    return pkgs;
  let subject = (p) => berry.has(p.lockfile) && p.source !== "workspace" && p.source !== "link", ownersOf = berrySlugOwners(pkgs.filter(subject)), cfg = await berryConfig(read), baseCfg = await berryConfig(baseRead), cmp = berryComparer(read, baseRead), notes = /* @__PURE__ */ new Map, zipped = /* @__PURE__ */ new Set, all, flag = (owners, why, unowned) => {
    if (owners.length === 0 && unowned !== void 0)
      all ??= unowned;
    for (let p of owners)
      if (!notes.has(p))
        notes.set(p, why);
  }, committed = [], scan = async (folder, kind, baseUsed) => {
    let sub = await submoduleChange(read, baseRead, folder);
    if (sub === "same")
      return;
    if (sub !== void 0) {
      all ??= sub;
      return;
    }
    let head = await listNames(read, folder);
    if (head === "unknown") {
      all ??= `cannot tell what Yarn installs from ${quoteClip(folder)} (it cannot be listed)`;
      return;
    }
    if (head.length > 0)
      committed.push(folder);
    let at = (name) => folder === "" ? name : `${folder}/${name}`, slugOf = (name, kindOf) => kind === "unplugged" ? kindOf === "dir" ? name : void 0 : kindOf === "file" ? ZIP_NAME.exec(name)?.[1] : void 0, what = (p) => kind === "unplugged" ? `Yarn's unplugged copy ${quoteClip(p)}` : ZIP_NAME.test(p) ? `committed Yarn cache zip ${quoteClip(p)}` : `committed file ${quoteClip(p)} in a Yarn cache folder`;
    for (let e of head) {
      let p = at(e.name), owners = ownersOf(slugOf(e.name, e.kind));
      if (kind === "cache")
        for (let o of owners)
          zipped.add(o);
      let c = e.kind === "other" ? { cannot: "not a regular file or directory" } : !baseUsed ? "differs" : e.kind === "dir" ? await cmp.dir(p) : await cmp.file(p);
      if (c === "same")
        continue;
      let why = c === "differs" ? `${what(p)} differs from the base (new or changed bytes)` : `cannot compare ${what(p)} with the base (${c.cannot})`;
      flag(owners, `${why}: Yarn installs it as committed`, `${why}, and it belongs to no package scriptkitty can name`);
    }
    if (!baseUsed)
      return;
    let base = await listNames(baseRead, folder), names = new Set(head.map((e) => e.name));
    for (let e of base === "unknown" ? [] : base)
      if (!names.has(e.name))
        flag(ownersOf(slugOf(e.name, e.kind)), `${what(at(e.name))} was removed in the PR: Yarn installs it from elsewhere`, void 0);
  };
  if (typeof cfg === "string")
    all = cfg;
  else {
    let baseOk = typeof baseCfg === "string" ? void 0 : baseCfg;
    for (let f of cfg.caches)
      await scan(f, "cache", baseOk?.caches.includes(f) === !0);
    if (await scan(cfg.unplugged, "unplugged", baseOk?.unplugged === cfg.unplugged), committed.length > 0)
      all ??= await attributesChange(cmp, committed);
    if (cfg.checksumBehavior !== void 0 && baseOk?.checksumBehavior !== cfg.checksumBehavior) {
      for (let p of zipped)
        if (!notes.has(p))
          notes.set(p, `the PR sets checksumBehavior ${quoteClip(cfg.checksumBehavior)} and a committed Yarn cache zip for it is in the tree: Yarn may install that zip unchecked`);
    }
  }
  return pkgs.map((pkg) => {
    if (!subject(pkg))
      return pkg;
    let note = all !== void 0 ? `${all}: Yarn may install any Berry entry from committed files` : notes.get(pkg);
    if (note === void 0)
      return pkg;
    let out = { ...pkg, unpinnable: note, registryNote: pkg.registryNote === void 0 ? note : `${pkg.registryNote}; ${note}` };
    if (pkg.source === "registry")
      out.source = "tarball", out.resolved = pkg.resolved ?? pkg.berryLocator ?? `${pkg.name}@npm:${pkg.version}`;
    return out;
  });
}
async function submoduleChange(read, baseRead, folder) {
  let parts = folder.split("/");
  for (let i = 1;i <= parts.length; i++) {
    let d = parts.slice(0, i).join("/"), h = await read.gitlink?.(d), b = await baseRead.gitlink?.(d);
    if (h === void 0 && b === void 0)
      continue;
    if (h === b)
      return "same";
    let how = b === void 0 ? "added in the PR" : h === void 0 ? "removed in the PR" : "moved to another commit";
    return `${quoteClip(d)} is a git submodule ${how}: a checkout with its submodules installs what that commit holds`;
  }
  return;
}
async function attributesChange(cmp, roots) {
  let dirs = /* @__PURE__ */ new Set([""]);
  for (let r of roots) {
    let parts = r.split("/");
    for (let i = 1;i < parts.length; i++)
      dirs.add(parts.slice(0, i).join("/"));
  }
  for (let d of [...dirs].sort()) {
    let f = d === "" ? ".gitattributes" : `${d}/.gitattributes`, c = await cmp.file(f);
    if (c === "same")
      continue;
    return c === "differs" ? `${quoteClip(f)} differs from the base: git may check out the committed install files with other bytes` : `cannot compare ${quoteClip(f)} with the base (${c.cannot})`;
  }
  return;
}
async function listNames(read, dir) {
  if (read.list === void 0)
    return "unknown";
  try {
    return await read.list(dir) ?? [];
  } catch (e) {
    if (!(e instanceof UsageError))
      throw e;
    return "unknown";
  }
}
async function berryConfig(read) {
  let text = await read(".yarnrc.yml"), rc = {};
  if (text !== void 0) {
    let doc;
    try {
      doc = parseStrictYaml(text, { failsafe: !0, yarnSubset: !0, sequences: !0, singleQuotes: !0 });
    } catch {
      return "cannot tell where Yarn caches packages (.yarnrc.yml cannot be read)";
    }
    if (isObj3(doc))
      rc = doc;
    else if (doc !== null && doc !== void 0 && doc !== "")
      return "cannot tell where Yarn caches packages (.yarnrc.yml is not a map)";
  }
  let folder = (key, dflt) => {
    let v = rc[key];
    if (v === void 0)
      return dflt;
    if (typeof v !== "string" || v.includes("$") || v.startsWith("/") || v.startsWith("~") || v.includes("\\") || /^[A-Za-z]:/.test(v))
      return !1;
    let parts = v.split("/").filter((x) => x !== "" && x !== ".");
    return parts.some((x) => x === "..") ? !1 : parts.join("/");
  }, bool = (key) => {
    let v = rc[key];
    return v === void 0 ? void 0 : v === "true" || v === "1" ? !0 : v === "false" || v === "0" ? !1 : "bad";
  }, bad = (key) => `cannot tell where Yarn caches packages (.yarnrc.yml ${key} is ${quoteClip(String(rc[key]))})`, globalCache = bool("enableGlobalCache") ?? !0;
  if (globalCache === "bad")
    return bad("enableGlobalCache");
  let mirror = bool("enableMirror") ?? !0;
  if (mirror === "bad")
    return bad("enableMirror");
  let caches = /* @__PURE__ */ new Set, gf = globalCache || mirror ? folder("globalFolder", void 0) : void 0;
  if (gf === !1)
    return bad("globalFolder");
  let globalCacheDir = gf === void 0 ? void 0 : gf === "" ? "cache" : `${gf}/cache`;
  if (globalCache) {
    if (globalCacheDir !== void 0)
      caches.add(globalCacheDir);
  } else {
    let cf = folder("cacheFolder", ".yarn/cache");
    if (cf === !1 || cf === void 0)
      return bad("cacheFolder");
    if (caches.add(cf), mirror && globalCacheDir !== void 0)
      caches.add(globalCacheDir);
  }
  let u = folder("pnpUnpluggedFolder", ".yarn/unplugged");
  if (u === !1)
    return bad("pnpUnpluggedFolder");
  let out = { caches: [...caches], unplugged: u ?? ".yarn/unplugged" }, st = folder("pnpmStoreFolder", void 0);
  if (st === !1)
    return bad("pnpmStoreFolder");
  if (st !== void 0 && st !== "node_modules" && !st.startsWith("node_modules/"))
    out.store = st;
  let cb = rc.checksumBehavior;
  if (cb !== void 0 && cb !== "throw")
    out.checksumBehavior = typeof cb === "string" ? cb : "(not a string)";
  return out;
}
var WORKSPACE_DIRS_LIMIT = 1e4;
function joinRel(dir, rel) {
  if (rel.startsWith("/") || rel.includes("\\") || /^[A-Za-z]:/.test(rel))
    return;
  let parts = [...dir.split("/"), ...rel.split("/")].filter((x) => x !== "" && x !== ".");
  return parts.includes("..") ? void 0 : parts.join("/");
}
async function packageDirs(read, lockfiles, pkgs) {
  let out = /* @__PURE__ */ new Set, visited = 0, dirsUnder = async (dir, deep) => {
    let found = [], stack = [dir];
    while (stack.length > 0) {
      let d = stack.pop(), ents = await listNames(read, d);
      if (ents === "unknown")
        return `${quoteClip(d)} cannot be listed`;
      for (let e of ents) {
        if (e.kind !== "dir" && e.gitlink === void 0 || e.name === "node_modules" || e.name.startsWith("."))
          continue;
        if (++visited > WORKSPACE_DIRS_LIMIT)
          return "too many folders to look for workspaces in";
        let sub = d === "" ? e.name : `${d}/${e.name}`;
        if (found.push(sub), deep)
          stack.push(sub);
      }
    }
    return found;
  }, expand = async (root, pattern) => {
    if (pattern.startsWith("!"))
      return;
    if (joinRel("", pattern) === void 0)
      return;
    let cur = [root];
    for (let seg of pattern.split("/").filter((x) => x !== "" && x !== ".")) {
      let next = [];
      for (let c of cur)
        if (seg === "**") {
          let all = await dirsUnder(c, !0);
          if (typeof all === "string")
            return all;
          next.push(c, ...all);
        } else if (/[*?[\]{}()!+@]/.test(seg)) {
          let all = await dirsUnder(c, !1);
          if (typeof all === "string")
            return all;
          next.push(...all);
        } else
          next.push(c === "" ? seg : `${c}/${seg}`);
      cur = next;
    }
    for (let c of cur)
      out.add(c);
    return;
  }, roots = new Set(lockfiles.map((l) => joinRel(path5.posix.dirname(l.path), "") ?? ""));
  for (let r of roots)
    out.add(r);
  for (let p of pkgs) {
    if (p.source !== "workspace" || p.resolved?.startsWith("workspace:") !== !0)
      continue;
    let d = joinRel(joinRel(path5.posix.dirname(p.lockfile), "") ?? "", p.resolved.slice(10));
    if (d !== void 0)
      out.add(d);
  }
  let strings = (v) => Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  for (let r of roots) {
    let patterns = [], at = (f) => r === "" ? f : `${r}/${f}`, tryParse = async (f, parse) => {
      let t = await read(at(f));
      if (t === void 0)
        return;
      try {
        return parse(t);
      } catch {
        return;
      }
    }, pj = await tryParse("package.json", (t) => JSON.parse(t));
    if (isObj3(pj))
      patterns.push(...strings(pj.workspaces), ...isObj3(pj.workspaces) ? strings(pj.workspaces.packages) : []);
    let ws = await tryParse("pnpm-workspace.yaml", (t) => parseStrictYaml(t));
    if (isObj3(ws))
      patterns.push(...strings(ws.packages));
    for (let f of ["deno.json", "deno.jsonc"]) {
      let d = await tryParse(f, parseJsonc);
      if (isObj3(d))
        patterns.push(...strings(d.workspace), ...isObj3(d.workspace) ? strings(d.workspace.members) : []);
    }
    for (let pat of patterns) {
      let why = await expand(r, pat);
      if (why !== void 0)
        return why;
    }
  }
  return [...out].filter((d) => !d.split("/").includes("node_modules"));
}
function special(h, b) {
  if (h.gitlink !== void 0 || b.gitlink !== void 0)
    return h.gitlink !== void 0 && h.gitlink === b.gitlink ? "same" : "differs";
  if (h.symlink === !0 && b.symlink === !0)
    return;
  return { cannot: "not a regular file, directory, symbolic link or submodule" };
}
async function treeChanges(cmp, head, base, root) {
  let out = [], stack = [root];
  while (stack.length > 0) {
    let d = stack.pop(), h = await listNames(head, d), b = await listNames(base, d);
    if (h === "unknown" || b === "unknown")
      return `cannot list ${quoteClip(d)}`;
    let pairs = /* @__PURE__ */ new Map;
    for (let e of h)
      pairs.set(e.name, [e, void 0]);
    for (let e of b)
      pairs.set(e.name, [pairs.get(e.name)?.[0], e]);
    for (let [name, [he, be]] of pairs) {
      if (!cmp.tick())
        return "too many files to compare";
      let p = `${d}/${name}`, hk = he?.kind, bk = be?.kind;
      if (hk === "dir" || bk === "dir") {
        if (stack.push(p), (hk ?? "dir") !== "dir" || (bk ?? "dir") !== "dir")
          out.push({ path: p, why: "differs" });
        continue;
      }
      let why = hk !== bk ? "differs" : hk === "file" ? await cmp.file(p) : special(he, be) ?? await cmp.link(p);
      if (why !== "same")
        out.push({ path: p, why });
    }
  }
  return out;
}
function nodeModulesOwner(p) {
  let segs = p.split("/"), i = segs.lastIndexOf("node_modules"), a = segs[i + 1], b = segs[i + 2];
  if (i < 0 || a === void 0)
    return;
  if (a.startsWith("@"))
    return b === void 0 ? void 0 : { name: `${a}/${b}` };
  if (!a.startsWith("."))
    return { name: a };
  if (b === void 0)
    return;
  if (a === ".pnpm" || a === ".bun" || a === ".deno") {
    let at = b.indexOf("@", 1);
    return at < 0 ? void 0 : { name: b.slice(0, at).replace("+", "/") };
  }
  return a === ".store" ? { slug: b } : void 0;
}
async function applyCommittedNodeModules(pkgs, lockfiles, read, baseRead) {
  let pmLocks = lockfiles.filter((l) => l.adapter.pm !== "npm");
  if (pmLocks.length === 0)
    return pkgs;
  let covered = new Set(pmLocks.map((l) => l.path)), mine = pkgs.filter((p) => covered.has(p.lockfile)), byName = /* @__PURE__ */ new Map;
  for (let p of mine)
    byName.set(p.name, [...byName.get(p.name) ?? [], p]);
  let berry = new Set(pmLocks.filter((l) => l.adapter.pm === "yarn-berry").map((l) => l.path)), bySlug = berrySlugOwners(mine.filter((p) => berry.has(p.lockfile))), cmp = berryComparer(read, baseRead), notes = /* @__PURE__ */ new Map, all, flag = (owners, what) => {
    if (owners.length === 0)
      all ??= `${what}, and it belongs to no package scriptkitty can name`;
    for (let o of owners)
      if (!notes.has(o))
        notes.set(o, `${what}: the package manager reuses the committed node_modules as it is`);
  }, describe = (c) => c.why === "differs" ? `committed ${quoteClip(c.path)} differs from the base (new, changed or removed)` : c.why === "same" ? "" : `cannot compare the committed ${quoteClip(c.path)} with the base (${c.why.cannot})`, trees = [], dirs = await packageDirs(read, pmLocks, mine);
  if (typeof dirs === "string")
    all = `cannot tell which committed node_modules the package manager reuses (${dirs})`;
  else
    for (let d of dirs)
      trees.push({ root: d === "" ? "node_modules" : `${d}/node_modules`, owner: nodeModulesOwner });
  if (berry.size > 0) {
    let cfg = await berryConfig(read);
    if (typeof cfg !== "string" && cfg.store !== void 0) {
      let store = cfg.store;
      trees.push({ root: store, owner: (p) => ({ slug: p.slice(store.length + 1).split("/")[0] }) });
    }
  }
  for (let t of trees) {
    if (all !== void 0)
      break;
    let sub = await submoduleChange(read, baseRead, t.root);
    if (sub === "same")
      continue;
    if (sub !== void 0) {
      all = sub;
      break;
    }
    let here = await listNames(read, t.root);
    if (here === "unknown")
      all = `cannot tell what is committed in ${quoteClip(t.root)} (it cannot be listed)`;
    if (here === "unknown" || here.length === 0)
      continue;
    if (all ??= await attributesChange(cmp, [t.root]), all !== void 0)
      break;
    let changes = await treeChanges(cmp, read, baseRead, t.root);
    if (typeof changes === "string") {
      all = `cannot compare the committed ${quoteClip(t.root)} with the base (${changes})`;
      break;
    }
    for (let c of changes) {
      let o = t.owner(c.path), owners = o === void 0 ? [] : ("name" in o) ? byName.get(o.name) ?? [] : bySlug(o.slug);
      flag(owners, describe(c));
    }
  }
  return pkgs.map((pkg) => {
    if (!covered.has(pkg.lockfile) || pkg.source === "workspace" || pkg.source === "link" || pkg.unpinnable !== void 0)
      return pkg;
    let note = all !== void 0 ? `${all}: the package manager may install any entry from the committed node_modules` : notes.get(pkg);
    if (note === void 0)
      return pkg;
    let out = { ...pkg, unpinnable: note, registryNote: pkg.registryNote === void 0 ? note : `${pkg.registryNote}; ${note}` };
    if (pkg.source === "registry")
      out.source = "tarball", out.resolved = pkg.resolved ?? pkg.berryLocator ?? `${pkg.name}@${pkg.version}`;
    return out;
  });
}
var pmsOf = (ls) => [...new Set(ls.map((l) => l.adapter.pm))], baseLockfileError = (e) => e instanceof LockfileError ? new LockfileError(`base ref: ${e.message}`) : e;
async function loadBase(o, base, h) {
  let exists = o.baseExists ?? (async (rel) => await base(rel) !== void 0), found;
  try {
    found = await detectLockfiles(base, exists);
  } catch (e) {
    if (!(e instanceof NoLockfileError || e instanceof BinaryLockfileError))
      throw baseLockfileError(e);
    if (found = [], e instanceof BinaryLockfileError)
      try {
        found = await detectLockfiles(base, async (rel) => rel !== "bun.lockb" && await exists(rel));
      } catch (e2) {
        if (!(e2 instanceof NoLockfileError))
          throw baseLockfileError(e2);
      }
  }
  if (o.lockfile !== void 0 && found.some((l) => l.path === o.lockfile))
    found = found.filter((l) => l.path === o.lockfile);
  let pkgs;
  try {
    pkgs = await parseAll(found, base);
  } catch (e) {
    throw baseLockfileError(e);
  }
  pkgs = await resolveLocalShadows(pkgs, base);
  try {
    return { pkgs, approvals: await readApprovals(pmsOf(h.lockfiles), base, h.lockfiles.map((l) => l.path)) };
  } catch (e) {
    throw e instanceof UsageError ? new UsageError(`base ref: ${e.message}`) : e;
  }
}
function approvedDeep(deep, pins, approvals) {
  let approved = new Set(approvals.map((a) => a.name));
  return (p) => deep || has4(pins.registry, p.name) || approved.has(p.name);
}
var entryIdentity = (p) => JSON.stringify([p.name, p.version, p.integrity ?? null, p.resolved ?? null, p.hasInstallScript]);
async function analyzeSplit(pkgs, client, deepFor) {
  let [deepRun, plainRun] = await Promise.all([
    analyzeAll(pkgs, client, deepFor, { deep: !0 }),
    analyzeAll(pkgs, client, (p) => !deepFor(p), { deep: !1 })
  ]), d = 0, n = 0;
  return pkgs.map((p) => deepFor(p) ? deepRun[d++] : plainRun[n++]);
}
var analyzeHead = (pkgs, client, deepFor) => analyzeSplit(pkgs.filter((p) => p.source !== "link" && p.source !== "workspace"), client, deepFor);
function analyzeBase(pkgs, head, pins, client, deepFor) {
  let need = new Set(head.filter((a) => a.pkg.source === "registry" && a.fp !== void 0 && !has4(pins.registry, a.pkg.name)).map((a) => a.pkg.name));
  return analyzeSplit(pkgs.filter((p) => p.source === "registry" && need.has(p.name)), client, deepFor);
}
async function committedTree(o, h) {
  let c = o.headCommitted;
  if (c === void 0)
    return o.head;
  for (let l of h.lockfiles) {
    let same;
    try {
      same = await c(l.path) === await o.head(l.path);
    } catch (e) {
      if (!(e instanceof UsageError))
        throw e;
      same = !1;
    }
    if (!same)
      return o.head;
  }
  return c;
}
var uniqueIds = (pkgs) => new Set(pkgs.map((p) => `${p.name}@${p.version}`)).size;
async function runCheck(o) {
  let h = await loadHead(o), approvals = h.approvals, basePkgs;
  if (o.base !== void 0) {
    let b = await loadBase(o, o.base, h);
    basePkgs = b.pkgs, approvals = h.approvals.filter((a) => b.approvals.some((x) => x.name === a.name && x.pm === a.pm));
  }
  if (o.base !== void 0) {
    let committed = await committedTree(o, h);
    h.pkgs = await applyBerryCache(h.pkgs, h.lockfiles, committed, o.base), h.pkgs = await applyCommittedNodeModules(h.pkgs, h.lockfiles, committed, o.base);
  }
  let approvedFor = approvedDeep(o.deep === !0, h.pins, approvals), headDeep = approvedFor, baseDeep = approvedFor;
  if (basePkgs !== void 0) {
    let inBase = new Set(basePkgs.map(entryIdentity)), changed = (p) => p.source === "registry" && !inBase.has(entryIdentity(p)), changedNames = new Set(h.pkgs.filter(changed).map((p) => p.name));
    headDeep = (p) => approvedFor(p) || changed(p), baseDeep = (p) => approvedFor(p) || changedNames.has(p.name);
  }
  let analyzed = await analyzeHead(h.pkgs, o.client, headDeep), base = basePkgs === void 0 ? void 0 : await analyzeBase(basePkgs, analyzed, h.pins, o.client, baseDeep), lockfilePms = Object.fromEntries(h.lockfiles.map((l) => [l.path, l.adapter.pm])), findings = diff({ head: analyzed, ...base !== void 0 ? { base } : {}, pins: h.pins, pmApprovals: approvals, lockfilePms }), count = (k) => findings.filter((f) => f.kind === k).length;
  return {
    schemaVersion: 1,
    tool: { name: "scriptkitty", version: VERSION },
    lockfiles: h.lockfiles.map((l) => ({ path: l.path, pm: l.adapter.pm })),
    summary: {
      deps: uniqueIds(h.pkgs.filter((p) => p.source !== "link" && p.source !== "workspace")),
      scripted: uniqueIds(analyzed.filter((a) => a.scripted === !0).map((a) => a.pkg)),
      changed: count("CHANGED_APPROVED"),
      new: count("NEW_SCRIPTED"),
      unverifiable: count("UNVERIFIABLE"),
      pending: count("PENDING"),
      incomplete: count("INCOMPLETE")
    },
    findings
  };
}
async function analyzeNames(o) {
  let h = await loadHead(o), want = new Set(o.names);
  return { analyzed: await analyzeHead(h.pkgs.filter((p) => want.has(p.name)), o.client, () => !0), pins: h.pins };
}
async function runInit(o) {
  let h = await loadHead(o), analyzed = await analyzeHead(h.pkgs, o.client, approvedDeep(o.deep === !0, h.pins, h.approvals)), pmOf = new Map(h.lockfiles.map((l) => [l.path, l.adapter.pm])), approved = new Set(h.approvals.map((a) => JSON.stringify([a.pm, a.name]))), isApproved = (p) => {
    let pm = pmOf.get(p.lockfile);
    return pm !== void 0 && approved.has(JSON.stringify([pm, p.name]));
  }, pins = h.pins, pending = [];
  for (let a of analyzed) {
    let { pkg } = a, pinnable;
    if (pkg.source === "registry") {
      if (a.fp === void 0 && a.scripted === !1 && a.incomplete === void 0)
        continue;
      if (a.fp !== void 0 && isDigestPinned(pins, pkg.name, a.fp.digest))
        continue;
      pinnable = a.fp !== void 0 && !has4(h.pins.registry, pkg.name);
    } else {
      if (isSourcePinned(pins, pkg))
        continue;
      pinnable = !has4(pins.sources, pkg.name);
    }
    if (pinnable && isApproved(pkg))
      try {
        pins = addPin(pins, a, o.now);
        continue;
      } catch (e) {
        if (!(e instanceof UsageError))
          throw e;
      }
    pending.push(a);
  }
  return { pins, pending };
}

// src/core/policy.ts
var TOKENS = {
  changed: "CHANGED_APPROVED",
  new: "NEW_SCRIPTED",
  unverifiable: "UNVERIFIABLE",
  pending: "PENDING",
  incomplete: "INCOMPLETE"
}, ANY = ["CHANGED_APPROVED", "NEW_SCRIPTED", "UNVERIFIABLE", "PENDING", "INCOMPLETE"], DEFAULT = ["CHANGED_APPROVED", "NEW_SCRIPTED", "UNVERIFIABLE"];
function parseFailOn(s) {
  if (s === void 0)
    return /* @__PURE__ */ new Set;
  let tokens = s === !0 ? [] : s.split(",").map((t) => t.trim());
  if (tokens.every((t) => t === ""))
    return new Set(DEFAULT);
  let out = /* @__PURE__ */ new Set;
  for (let t of tokens) {
    if (t === "none" || t === "")
      continue;
    if (t === "any")
      ANY.forEach((k) => out.add(k));
    else if (Object.prototype.hasOwnProperty.call(TOKENS, t))
      out.add(TOKENS[t]);
    else {
      let shown = t.length > 40 ? `${t.slice(0, 40)}...` : t;
      throw new UsageError(`unknown --fail-on value ${JSON.stringify(shown)}; expected changed, new, unverifiable, pending, incomplete, any or none`);
    }
  }
  return out;
}
function exitCode(findings, failOn) {
  if (failOn.size === 0)
    return 0;
  if (findings.some((f) => failOn.has(f.kind)))
    return 1;
  if (findings.some((f) => f.kind === "INCOMPLETE"))
    return 3;
  return 0;
}

// src/report/sanitize.ts
var UNSAFE_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\uFEFF]/u, SPACE_RE = /\p{Zs}/u;
function isUnsafe(ch) {
  return UNSAFE_RE.test(ch) || ch !== " " && SPACE_RE.test(ch);
}
function escapeCp(cp) {
  let hex = cp.toString(16).padStart(4, "0");
  return cp > 65535 ? `\\u{${hex.toUpperCase()}}` : `\\u${hex}`;
}
function sanitizeText(s, max = 300) {
  let pieces = [], len = 0;
  for (let ch of String(s)) {
    let cp = ch.codePointAt(0), piece = isUnsafe(ch) ? escapeCp(cp) : ch;
    pieces.push(piece), len += piece.length;
  }
  if (len <= max)
    return pieces.join("");
  let out = "";
  for (let piece of pieces) {
    if (out.length + piece.length > max - 1)
      break;
    out += piece;
  }
  return `${out}…`;
}
var URL_RE = /(?:https?:\/\/|www\.)[^\s]*/gi;
function codeSpan(s, max = 300) {
  let text = sanitizeText(s, max).replace(/<!--/g, `<${"‍"}!--`).replace(/-->/g, `--${"‍"}>`), longest = 0;
  for (let m of text.matchAll(/`+/g))
    longest = Math.max(longest, m[0].length);
  let fence = "`".repeat(longest + 1), pad = /^[` ]|[` ]$/.test(text) || text === "" ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}
function escapeChunk(s) {
  return s.replace(/<!--/g, "<\\!--").replace(/-->/g, "--\\>").replace(/[\\`*_[\]<>|~&!]/g, (c) => `\\${c}`).replace(/@/g, `@${"‍"}`).replace(/#/g, `#${"‍"}`);
}
function escapeMd(s, max = 300) {
  let text = sanitizeText(s, max), out = "", last = 0;
  for (let m of text.matchAll(URL_RE)) {
    let idx = m.index;
    out += escapeChunk(text.slice(last, idx)) + codeSpan(m[0]), last = idx + m[0].length;
  }
  return out + escapeChunk(text.slice(last));
}

// src/report/text.ts
var RESET = "\x1B[0m", COLORS = {
  high: "\x1B[31m",
  warn: "\x1B[33m",
  info: "\x1B[36m"
}, clip3 = (s) => sanitizeText(s, 120);
function summaryLine(r, fmt = clip3) {
  let s = r.summary, first = r.findings.find((f) => f.kind === "CHANGED_APPROVED"), changed = `${s.changed} changed since approval`;
  if (first) {
    let ver = first.fromVersion !== void 0 && first.version !== void 0 ? ` ${fmt(first.fromVersion)}→${fmt(first.version)}` : "";
    changed += ` (${fmt(first.name)}${ver})`;
  }
  return `\uD83D\uDC31 ${s.deps} deps · ${s.scripted} run install scripts · ${changed} · ${s.new} new · ${s.unverifiable} unverifiable`;
}
function findingLine(f, color) {
  let head = `${sanitizeText(f.severity.toUpperCase())} ${sanitizeText(f.kind)}`;
  if (color)
    head = `${COLORS[f.severity] ?? ""}${head}${RESET}`;
  let subject = sanitizeText(f.name);
  if (f.version !== void 0)
    subject += `@${sanitizeText(f.version)}`;
  if (f.fromVersion !== void 0)
    subject += ` (from ${sanitizeText(f.fromVersion)})`;
  return `${head} ${subject} — ${sanitizeText(f.detail)}`;
}
var BERRY_NOTE = "note: Yarn Berry may run every install script unless .yarnrc.yml sets enableScripts: false; scriptkitty can report but not prevent them", DENO_NOTE = "note: Deno runs an npm install script only for packages deno.json allowScripts or --allow-scripts=npm:<pkg> allows; a blanket allow (allowScripts: true, a bare --allow-scripts) approves nothing here, and --allow-scripts replaces deno.json allowScripts";
function guardLine(line) {
  return line.startsWith("::") || line.startsWith("##[") ? `> ${line}` : line;
}
function renderText(r, o) {
  let lines = [summaryLine(r), ...r.findings.map((f) => findingLine(f, o.color))];
  if (r.lockfiles.some((l) => l.pm === "yarn-classic"))
    lines.push("note: Yarn 1 runs every install script; scriptkitty can report but not prevent them");
  if (r.lockfiles.some((l) => l.pm === "yarn-berry"))
    lines.push(BERRY_NOTE);
  if (r.lockfiles.some((l) => l.pm === "deno"))
    lines.push(DENO_NOTE);
  return lines.map(guardLine).join(`
`) + `
`;
}

// src/report/markdown.ts
var pinFileWarning = (req) => [
  "> [!WARNING]",
  `> ⚠️ **scriptkitty.lock.json changed in this ${req}.** Approvals live in that file, so this ${req} can approve its own install scripts. Review every changed pin, and require a code owner review for the file (CODEOWNERS).`
];
function renderMarkdown(r, o) {
  let pinChanged = o?.pinFileChanged ?? r.meta?.pinFileChanged ?? !1, gitlab = o?.flavor === "gitlab", prose = (s, max) => gitlab ? codeSpan(s, max) : escapeMd(s, max), out = ["<!-- scriptkitty -->", ""];
  if (pinChanged)
    out.push(...pinFileWarning(gitlab ? "merge request" : "pull request"), "");
  if (out.push(summaryLine(r, (x) => prose(x, 120)), ""), r.findings.length === 0)
    out.push("No install-script findings.");
  else
    for (let f of r.findings) {
      let subject = codeSpan(f.version !== void 0 ? `${f.name}@${f.version}` : f.name);
      if (f.fromVersion !== void 0)
        subject += ` (from ${codeSpan(f.fromVersion)})`;
      let line = `- **${escapeMd(f.severity.toUpperCase())}** ${codeSpan(f.kind)} ${subject} — ${prose(f.detail)}`;
      if (f.lockfile !== void 0) {
        let loc = f.line !== void 0 ? `${f.lockfile}:${f.line}` : f.lockfile;
        line += ` (${codeSpan(loc)})`;
      }
      out.push(line);
    }
  if (r.lockfiles.some((l) => l.pm === "yarn-classic"))
    out.push("", escapeMd("note: Yarn 1 runs every install script; scriptkitty can report but not prevent them"));
  if (r.lockfiles.some((l) => l.pm === "yarn-berry"))
    out.push("", escapeMd(BERRY_NOTE));
  if (r.lockfiles.some((l) => l.pm === "deno"))
    out.push("", escapeMd(DENO_NOTE));
  return out.join(`
`) + `
`;
}

// src/util/fsread.ts
import { createHash as createHash4 } from "node:crypto";
import * as fs from "node:fs/promises";
import { constants } from "node:fs";
import * as path6 from "node:path";
var MAX_FILE_BYTES = 52428800;
function checkRel(relPath) {
  if (relPath === "" || relPath.includes("\x00") || relPath.includes("\\") || relPath.startsWith("/") || path6.isAbsolute(relPath) || relPath.split("/").includes(".."))
    throw new UsageError(`unsafe path ${quoteClip(relPath)}`);
}
async function resolveInside(rootAbs, rootReal, relPath) {
  checkRel(relPath);
  let real;
  try {
    real = await fs.realpath(path6.resolve(rootAbs, relPath));
  } catch (e) {
    let code = e.code;
    if (code === "ENOENT" || code === "ENOTDIR")
      return;
    if (code === "ELOOP" || code === "EACCES" || code === "ENAMETOOLONG")
      throw new UsageError(`cannot read ${quoteClip(relPath)}: ${code}`);
    throw e;
  }
  let rr = await rootReal;
  if (real !== rr && !real.startsWith(rr.endsWith(path6.sep) ? rr : rr + path6.sep))
    throw new UsageError(`path ${quoteClip(relPath)} resolves outside the project root`);
  return real;
}
function fsExists(root) {
  let rootAbs = path6.resolve(root), rootReal = fs.realpath(rootAbs);
  return rootReal.catch(() => {
    return;
  }), async (relPath) => {
    let real = await resolveInside(rootAbs, rootReal, relPath);
    if (real === void 0)
      return !1;
    try {
      return (await fs.stat(real)).isFile();
    } catch (e) {
      let code = e.code;
      if (code === "ENOENT" || code === "ENOTDIR")
        return !1;
      throw new UsageError(`cannot stat ${quoteClip(relPath)}: ${code ?? "error"}`);
    }
  };
}
function fsReader(root, opts = {}) {
  let maxBytes = opts.maxBytes ?? MAX_FILE_BYTES, rootAbs = path6.resolve(root), rootReal = fs.realpath(rootAbs);
  rootReal.catch(() => {
    return;
  });
  let list = async (relDir) => {
    let real = relDir === "" ? await rootReal : await resolveInside(rootAbs, rootReal, relDir);
    if (real === void 0)
      return;
    let ents;
    try {
      ents = await fs.readdir(real, { withFileTypes: !0 });
    } catch (e) {
      let code = e.code;
      if (code === "ENOENT" || code === "ENOTDIR")
        return;
      throw new UsageError(`cannot list ${quoteClip(relDir)}: ${code ?? "error"}`);
    }
    return ents.map((d) => {
      if (d.isDirectory())
        return { name: d.name, kind: "dir" };
      if (d.isFile())
        return { name: d.name, kind: "file" };
      return d.isSymbolicLink() ? { name: d.name, kind: "other", symlink: !0 } : { name: d.name, kind: "other" };
    });
  }, readBytes = async (relPath) => {
    let real = await resolveInside(rootAbs, rootReal, relPath);
    if (real === void 0)
      return;
    let fh;
    try {
      fh = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch (e) {
      let code = e.code;
      if (code === "ENOENT")
        return;
      if (code === "ELOOP" || code === "EACCES" || code === "EISDIR" || code === "ENAMETOOLONG")
        throw new UsageError(`cannot read ${quoteClip(relPath)}: ${code}`);
      throw e;
    }
    try {
      let st = await fh.stat();
      if (!st.isFile())
        return;
      if (st.size > maxBytes)
        throw new UsageError(`file too large: ${quoteClip(relPath)}`);
      let buf = Buffer.allocUnsafe(maxBytes + 1 > st.size + 1 ? st.size + 1 : maxBytes + 1), n = 0;
      while (n < buf.length) {
        let { bytesRead } = await fh.read(buf, n, buf.length - n, n);
        if (bytesRead === 0)
          break;
        n += bytesRead;
      }
      if (n > maxBytes)
        throw new UsageError(`file too large: ${quoteClip(relPath)}`);
      return buf.subarray(0, n);
    } finally {
      await fh.close();
    }
  };
  return Object.assign(async (relPath) => (await readBytes(relPath))?.toString("utf8"), { list, digest: async (relPath) => {
    let b = await readBytes(relPath);
    return b === void 0 ? void 0 : { sha256: createHash4("sha256").update(b).digest("hex"), size: b.length };
  }, linkTarget: async (relPath) => {
    checkRel(relPath);
    let parent = path6.posix.dirname(relPath), dir = parent === "." ? await rootReal : await resolveInside(rootAbs, rootReal, parent);
    if (dir === void 0)
      return;
    try {
      return await fs.readlink(path6.join(dir, path6.posix.basename(relPath)), "utf8");
    } catch (e) {
      let code = e.code;
      if (code === "ENOENT" || code === "ENOTDIR" || code === "EINVAL")
        return;
      throw new UsageError(`cannot read the link ${quoteClip(relPath)}: ${code ?? "error"}`);
    }
  } });
}

// src/util/git.ts
import { execFile } from "node:child_process";
import { createHash as createHash5 } from "node:crypto";
import { realpath as realpath2, stat as stat2 } from "node:fs/promises";
import * as path7 from "node:path";
var REF_RE = /^[A-Za-z0-9._/@^~{}-]+$/, OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, MAX_BUFFER = 67108864, realFs = {
  async isExecutableFile(p) {
    try {
      let st = await stat2(p);
      return st.isFile() && (process.platform === "win32" || (st.mode & 73) !== 0);
    } catch {
      return !1;
    }
  },
  realpath: (p) => realpath2(p),
  async exists(p) {
    try {
      return await stat2(p), !0;
    } catch {
      return !1;
    }
  }
};
async function locateGit(o) {
  let win = o.platform === "win32", P = win ? path7.win32 : path7.posix, fs = o.fs ?? realFs, pathVar;
  for (let [k, v] of Object.entries(o.env))
    if ((win ? k.toUpperCase() : k) === "PATH" && v !== void 0)
      pathVar = v;
  let canon = async (p) => {
    let r = await fs.realpath(p).catch(() => P.resolve(p));
    return win ? r.toLowerCase() : r;
  }, cwd = P.resolve(o.cwd), roots = [await canon(cwd)];
  for (let d = cwd;; d = P.dirname(d)) {
    if (await fs.exists(P.join(d, ".git"))) {
      roots.push(await canon(d));
      break;
    }
    if (P.dirname(d) === d)
      break;
  }
  let inside = (p) => roots.some((r) => {
    let rel = P.relative(r, p);
    return rel === "" || !rel.startsWith("..") && !P.isAbsolute(rel);
  }), names = win ? ["git.com", "git.exe"] : ["git"];
  for (let dir of (pathVar ?? "").split(win ? ";" : ":")) {
    let d = win ? dir.replace(/^"(.*)"$/, "$1") : dir;
    if (d === "" || !P.isAbsolute(d) || win && !/^[A-Za-z]:[\\/]|^[\\/]{2}/.test(d))
      continue;
    if (inside(await canon(d)))
      continue;
    for (let n of names) {
      let file = P.join(d, n);
      if (!await fs.isExecutableFile(file))
        continue;
      if (inside(await canon(file)))
        continue;
      return file;
    }
  }
  throw new UsageError("cannot find git: no absolute PATH entry outside the checkout holds a git executable");
}
var located = /* @__PURE__ */ new Map;
function gitPath(cwd) {
  let key = `${process.env.PATH ?? process.env.Path ?? ""}\x00${cwd}`, p = located.get(key);
  if (p === void 0)
    p = locateGit({ platform: process.platform, cwd, env: process.env }), p.catch(() => located.delete(key)), located.set(key, p);
  return p;
}
async function git(cwd, args) {
  let exe = await gitPath(cwd);
  return new Promise((resolve, reject) => {
    execFile(exe, args, { cwd, maxBuffer: MAX_BUFFER, encoding: "buffer", windowsHide: !0 }, (err, stdout, stderr) => {
      let errText = stderr.toString("utf8");
      if (err === null)
        return resolve({ code: 0, stdout, stderr: errText });
      let code = err.code;
      if (typeof code === "number")
        return resolve({ code, stdout, stderr: errText });
      let signal = err.signal;
      if (typeof signal === "string")
        return reject(new UsageError(`git was terminated by ${signal}`));
      if (code === "ENOENT")
        return reject(new UsageError(`cannot run git in ${quoteClip(cwd)}: ENOENT`));
      if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
        return reject(new UsageError("git output exceeded the size limit"));
      reject(err);
    });
  });
}
var firstLine = (s) => quoteClip(s.trim().split(`
`)[0] ?? "");
function gitReader(cwd, ref, what = "base ref") {
  if (ref.startsWith("-") || !REF_RE.test(ref))
    throw new UsageError(`invalid base ref ${quoteClip(ref)}`);
  let resolved, resolveRef = () => resolved ??= (async () => {
    let top = await git(cwd, ["rev-parse", "--show-prefix"]);
    if (top.code !== 0)
      throw new UsageError(`--base needs a git repository: ${firstLine(top.stderr)}`);
    let prefix = top.stdout.toString("utf8").replace(/\r?\n$/, ""), v = await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]), sha = v.stdout.toString("utf8").trim();
    if (v.code !== 0 || !OID_RE.test(sha))
      throw new UsageError(`base ref ${quoteClip(ref)} not found; in CI use actions/checkout with fetch-depth: 0`);
    return { sha, prefix };
  })();
  async function entry(rel) {
    checkRel(rel);
    let { sha, prefix } = await resolveRef(), path = prefix + rel, r = await git(cwd, ["--literal-pathspecs", "ls-tree", "-z", "-l", "--full-tree", sha, "--", path]);
    if (r.code !== 0)
      throw new UsageError(`cannot look up ${quoteClip(rel)} at ${what}: ${firstLine(r.stderr)}`);
    for (let rec of r.stdout.toString("utf8").split("\x00")) {
      let tab = rec.indexOf("\t");
      if (tab < 0 || rec.slice(tab + 1) !== path)
        continue;
      let [mode = "", type = "", oid = "", size = ""] = rec.slice(0, tab).split(/ +/);
      return { mode, type, oid, size: type === "blob" ? Number(size) : 0 };
    }
    return;
  }
  async function list(rel) {
    if (rel !== "")
      checkRel(rel);
    let { sha, prefix } = await resolveRef(), dir = rel === "" ? prefix : `${prefix}${rel}/`, args = ["--literal-pathspecs", "ls-tree", "-z", "--full-tree", sha];
    if (dir !== "")
      args.push("--", dir);
    let r = await git(cwd, args);
    if (r.code !== 0)
      throw new UsageError(`cannot list ${quoteClip(rel)} at ${what}: ${firstLine(r.stderr)}`);
    let out = [];
    for (let rec of r.stdout.toString("utf8").split("\x00")) {
      let tab = rec.indexOf("\t");
      if (tab < 0)
        continue;
      let p = rec.slice(tab + 1);
      if (!p.startsWith(dir) || p.length === dir.length || p.slice(dir.length).includes("/"))
        continue;
      let [mode = "", type = "", oid = ""] = rec.slice(0, tab).split(/ +/), name = p.slice(dir.length);
      if (type === "tree")
        out.push({ name, kind: "dir" });
      else if (type === "blob" && mode !== "120000")
        out.push({ name, kind: "file" });
      else if (type === "blob")
        out.push({ name, kind: "other", symlink: !0 });
      else if (type === "commit" && mode === "160000" && OID_RE.test(oid))
        out.push({ name, kind: "other", gitlink: oid });
      else
        out.push({ name, kind: "other" });
    }
    return out.length === 0 ? void 0 : out;
  }
  async function readBytes(rel) {
    let e = await entry(rel);
    if (e === void 0 || e.type !== "blob")
      return;
    if (e.mode === "120000")
      throw new UsageError(`cannot read ${quoteClip(rel)} at ${what}: symbolic link`);
    if (!OID_RE.test(e.oid))
      throw new UsageError(`cannot read ${quoteClip(rel)} at ${what}: unexpected git output`);
    if (!(e.size <= MAX_FILE_BYTES))
      throw new UsageError(`file too large: ${quoteClip(rel)}`);
    let r = await git(cwd, ["cat-file", "blob", e.oid]);
    if (r.code !== 0)
      throw new UsageError(`cannot read ${quoteClip(rel)} at ${what}: ${firstLine(r.stderr)}`);
    if (r.stdout.length > MAX_FILE_BYTES)
      throw new UsageError(`file too large: ${quoteClip(rel)}`);
    return r.stdout;
  }
  return {
    read: Object.assign(async (rel) => (await readBytes(rel))?.toString("utf8"), { list, digest: async (rel) => {
      let b = await readBytes(rel);
      return b === void 0 ? void 0 : { sha256: createHash5("sha256").update(b).digest("hex"), size: b.length };
    }, linkTarget: async (rel) => {
      let e = await entry(rel);
      if (e === void 0 || e.type !== "blob" || e.mode !== "120000")
        return;
      if (!OID_RE.test(e.oid))
        throw new UsageError(`cannot read ${quoteClip(rel)} at ${what}: unexpected git output`);
      if (!(e.size <= MAX_FILE_BYTES))
        throw new UsageError(`file too large: ${quoteClip(rel)}`);
      let r = await git(cwd, ["cat-file", "blob", e.oid]);
      if (r.code !== 0)
        throw new UsageError(`cannot read ${quoteClip(rel)} at ${what}: ${firstLine(r.stderr)}`);
      return r.stdout.toString("utf8");
    }, gitlink: async (rel) => {
      let e = await entry(rel);
      return e !== void 0 && e.type === "commit" && e.mode === "160000" && OID_RE.test(e.oid) ? e.oid : void 0;
    } }),
    async exists(rel) {
      let e = await entry(rel);
      return e !== void 0 && e.type === "blob" && e.mode !== "120000";
    }
  };
}
async function gitHeadReader(cwd) {
  let sha = await gitHeadSha(cwd);
  return sha === void 0 ? void 0 : gitReader(cwd, sha, "head commit");
}
async function gitHeadSha(cwd) {
  let r;
  try {
    r = await git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  } catch (e) {
    if (e instanceof UsageError)
      return;
    throw e;
  }
  let sha = r.stdout.toString("utf8").trim();
  return r.code === 0 && OID_RE.test(sha) ? sha : void 0;
}
async function trackedLockfiles(cwd, names) {
  let r;
  try {
    r = await git(cwd, ["-c", "core.fsmonitor=false", "ls-files", "-z", "--", ...names.map((n) => `*${n}`)]);
  } catch {
    return;
  }
  if (r.code !== 0)
    return;
  let want = new Set(names);
  return r.stdout.toString("utf8").split("\x00").filter((p) => p !== "" && want.has(p.slice(p.lastIndexOf("/") + 1)) && !p.split("/").includes("node_modules"));
}

// src/integrations/github.ts
var COMMENT_MARKER = "<!-- scriptkitty -->", STATUS_CONTEXT = "scriptkitty", MAX_COMMENT_CHARS = 65000, OID_RE2 = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, PER_PAGE = 100, MAX_PAGES = 100, TIMEOUT_MS = 30000;

class GitHubApiError extends Error {
  status;
  name = "GitHubApiError";
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}
var isObj6 = (x) => typeof x === "object" && x !== null && !Array.isArray(x);
async function request(o, method, route, path, query, body) {
  if (!REPO_RE.test(o.repo))
    throw new UsageError(`invalid repository ${JSON.stringify(sanitizeText(o.repo, 100))}`);
  let url = new URL(`${o.api.replace(/\/+$/, "")}/repos/${o.repo}${path}`);
  for (let [k, v] of Object.entries(query ?? {}))
    url.searchParams.set(k, v);
  let doFetch = o.fetch ?? fetch, res;
  try {
    res = await doFetch(url, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${o.token}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "scriptkitty",
        ...body !== void 0 ? { "content-type": "application/json" } : {}
      },
      ...body !== void 0 ? { body: JSON.stringify(body) } : {},
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (e) {
    throw new GitHubApiError(`GitHub API ${method} ${route} failed: ${e instanceof Error ? sanitizeText(e.name, 60) : "network error"}`, 0);
  }
  if (!res.ok)
    throw await res.body?.cancel().catch(() => {
      return;
    }), new GitHubApiError(`GitHub API ${method} ${route} failed: HTTP ${res.status}`, res.status);
  let text = await res.text();
  if (text === "")
    return;
  try {
    return JSON.parse(text);
  } catch {
    throw new GitHubApiError(`GitHub API ${method} ${route} returned invalid JSON`, res.status);
  }
}
async function findPaged(o, route, path, query, stop) {
  for (let page = 1;page <= MAX_PAGES; page++) {
    let items = await request(o, "GET", route, path, { ...query, per_page: String(PER_PAGE), page: String(page) });
    if (!Array.isArray(items))
      throw new GitHubApiError(`GitHub API GET ${route} returned a non-list`, 200);
    let hit = items.find(stop);
    if (hit !== void 0)
      return hit;
    if (items.length < PER_PAGE)
      return;
  }
  return;
}
async function collectPaged(o, route, path, query, keep) {
  let out = [];
  return await findPaged(o, route, path, query, (x) => {
    if (keep(x))
      out.push(x);
    return !1;
  }), out;
}
async function upsertPrComment(o) {
  let ours = (c) => isObj6(c) && typeof c.body === "string" && c.body.startsWith(COMMENT_MARKER) && isObj6(c.user) && c.user.type === "Bot", found = await findPaged(o, "list comments", `/issues/${o.pr}/comments`, {}, ours), id = isObj6(found) ? found.id : void 0;
  if (typeof id === "number" && Number.isSafeInteger(id))
    return await request(o, "PATCH", "update comment", `/issues/comments/${id}`, void 0, { body: o.body }), "updated";
  return await request(o, "POST", "create comment", `/issues/${o.pr}/comments`, void 0, { body: o.body }), "created";
}
async function postCommitStatus(o) {
  if (!OID_RE2.test(o.sha))
    throw new UsageError("invalid commit sha for the status");
  await request(o, "POST", "create status", `/statuses/${o.sha}`, void 0, {
    state: o.state,
    context: o.context ?? STATUS_CONTEXT,
    description: sanitizeText(o.description, 140),
    ...o.targetUrl !== void 0 ? { target_url: o.targetUrl } : {}
  });
}
var MAX_PULLS = 10, posInt = (x) => typeof x === "number" && Number.isSafeInteger(x) && x > 0;
async function resolvePullRequest(o) {
  let run = isObj6(o.event) ? o.event.workflow_run : void 0;
  if (!isObj6(run))
    throw new UsageError("comment mode needs a workflow_run event (on: workflow_run)");
  if (run.event !== "pull_request")
    return { kind: "skip", reason: `the analyze run was triggered by ${sanitizeText(String(run.event), 40)}, not by a pull request` };
  let headSha = run.head_sha;
  if (typeof headSha !== "string" || !OID_RE2.test(headSha))
    throw new UsageError("workflow_run.head_sha is not a commit SHA");
  let candidates = /* @__PURE__ */ new Set;
  if (o.prNumber !== void 0)
    candidates.add(o.prNumber);
  let prs = Array.isArray(run.pull_requests) ? run.pull_requests : [];
  for (let p of prs)
    if (isObj6(p) && posInt(p.number))
      candidates.add(p.number);
  let hits = await collectPaged(o, "list pulls", "/pulls", { state: "open" }, (p) => isObj6(p) && isObj6(p.head) && p.head.sha === headSha);
  for (let h of hits)
    if (isObj6(h) && posInt(h.number))
      candidates.add(h.number);
  let pulls = [], moved;
  for (let n of [...candidates].sort((a, b) => a - b)) {
    let pr = await request(o, "GET", "get pull", `/pulls/${n}`);
    if (!isObj6(pr) || !isObj6(pr.head) || !isObj6(pr.base))
      throw new GitHubApiError("GitHub API GET get pull returned an unexpected body", 200);
    let baseRepo = isObj6(pr.base.repo) ? pr.base.repo.full_name : void 0;
    if (typeof baseRepo !== "string" || baseRepo.toLowerCase() !== o.repo.toLowerCase())
      continue;
    if (pr.state !== "open")
      continue;
    let prHead = pr.head.sha;
    if (prHead !== headSha) {
      let now = typeof prHead === "string" && OID_RE2.test(prHead) ? ` (its head is now ${prHead.slice(0, 12)})` : "";
      moved ??= `pull request #${n} was updated since this run${now}; the run for the new head checks it`;
      continue;
    }
    let baseSha = pr.base.sha, baseRef = pr.base.ref;
    if (typeof baseSha !== "string" || !OID_RE2.test(baseSha))
      throw new GitHubApiError("GitHub API GET get pull returned no base SHA", 200);
    if (pulls.push({ number: n, baseSha, baseRef: typeof baseRef === "string" ? baseRef : "" }), pulls.length > MAX_PULLS)
      return { kind: "too-many", headSha };
  }
  if (pulls.length > 0)
    return { kind: "ok", headSha, pulls };
  return { kind: "skip", reason: moved ?? `no open pull request in ${o.repo} has head ${headSha.slice(0, 12)}` };
}
async function pinFileChanged(cwd, base) {
  let [before, after] = await Promise.all([gitReader(cwd, base).read(PIN_FILENAME), fsReader(cwd)(PIN_FILENAME)]);
  return before !== after;
}
function clampMarkdown(md, max, reserve = 0) {
  let budget = max - reserve;
  if (md.length <= budget)
    return md;
  let lines = md.split(`
`), note = (n) => `
_… ${n} more findings not shown (size limit); the JSON report has the full list._
`, kept = "", i = 0;
  for (;i < lines.length; i++) {
    let next = kept + lines[i] + `
`;
    if (next.length + note(lines.length).length > budget)
      break;
    kept = next;
  }
  let dropped = lines.slice(i).filter((l) => l.startsWith("- ")).length;
  return kept + note(dropped);
}
function commentBody(r, o) {
  let short = (s) => codeSpan(s.slice(0, 12)), footer = [
    "",
    `**scriptkitty status: ${escapeMd(o.verdict.state)}** — ${escapeMd(o.verdict.description)}`,
    "",
    `Checked ${short(o.headSha)} against base ${short(o.baseSha)} by the scriptkitty comment workflow. Only its \`${STATUS_CONTEXT}\` commit status is a merge gate; the analyze workflow's check is not.`,
    ""
  ].join(`
`);
  return clampMarkdown(renderMarkdown(r, { pinFileChanged: o.pinFileChanged }), MAX_COMMENT_CHARS, footer.length) + footer;
}

// src/integrations/gitlab.ts
var NOTE_MARKER = COMMENT_MARKER, MAX_NOTE_CHARS = 1e5, PER_PAGE2 = 100, MAX_PAGES2 = 100, TIMEOUT_MS2 = 30000, TOKEN_RE = /^[\x21-\x7e]+$/;

class GitLabApiError extends Error {
  status;
  name = "GitLabApiError";
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}
var isObj7 = (x) => typeof x === "object" && x !== null && !Array.isArray(x), isId = (x) => typeof x === "number" && Number.isSafeInteger(x) && x > 0;
function context(o) {
  if (!TOKEN_RE.test(o.token))
    throw new UsageError("SCRIPTKITTY_GITLAB_TOKEN is empty or contains characters a header cannot hold");
  let base;
  try {
    base = new URL(o.api);
  } catch {
    throw new UsageError("invalid GitLab API URL (CI_API_V4_URL)");
  }
  if (base.protocol !== "https:" && base.protocol !== "http:" || base.username !== "" || base.password !== "" || base.search !== "" || base.hash !== "")
    throw new UsageError("invalid GitLab API URL (CI_API_V4_URL): expected http(s)://host/api/v4 without credentials or query");
  if (!/^[1-9][0-9]{0,18}$/.test(o.projectId))
    throw new UsageError("invalid GitLab project id (CI_PROJECT_ID)");
  if (!isId(o.mrIid))
    throw new UsageError("invalid merge request iid (CI_MERGE_REQUEST_IID)");
  return { origin: base.origin, basePath: base.pathname.replace(/\/+$/, ""), token: o.token, fetch: o.fetch ?? fetch };
}
var apiUrl = (c, path) => new URL(`${c.origin}${c.basePath}${path}`), insideApi = (c, u) => u.origin === c.origin && u.pathname.startsWith(`${c.basePath}/`);
async function request2(c, method, route, url, body) {
  if (!insideApi(c, url))
    throw new GitLabApiError(`GitLab API ${method} ${route}: refusing a URL outside the API`, 0);
  let res;
  try {
    res = await c.fetch(url, {
      method,
      headers: {
        accept: "application/json",
        "private-token": c.token,
        "user-agent": "scriptkitty",
        ...body !== void 0 ? { "content-type": "application/json" } : {}
      },
      ...body !== void 0 ? { body: JSON.stringify(body) } : {},
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS2)
    });
  } catch (e) {
    throw new GitLabApiError(`GitLab API ${method} ${route} failed: ${e instanceof Error ? sanitizeText(e.name, 60) : "network error"}`, 0);
  }
  if (!res.ok)
    throw await res.body?.cancel().catch(() => {
      return;
    }), new GitLabApiError(`GitLab API ${method} ${route} failed: HTTP ${res.status}`, res.status);
  let text = await res.text();
  if (text === "")
    return { data: void 0, headers: res.headers };
  try {
    return { data: JSON.parse(text), headers: res.headers };
  } catch {
    throw new GitLabApiError(`GitLab API ${method} ${route} returned invalid JSON`, res.status);
  }
}
function nextPage(c, route, current, headers) {
  let xNext = headers.get("x-next-page");
  if (xNext !== null) {
    if (xNext.trim() === "")
      return;
    if (!/^[1-9][0-9]{0,6}$/.test(xNext.trim()))
      throw new GitLabApiError(`GitLab API GET ${route} returned an invalid x-next-page header`, 200);
    let u = new URL(current);
    return u.searchParams.set("page", xNext.trim()), u;
  }
  let link = headers.get("link");
  if (link === null)
    return;
  for (let part of link.split(",")) {
    let m = /^\s*<([^>]*)>\s*;(.*)$/.exec(part);
    if (m === null || !/(?:^|;)\s*rel="?next"?\s*(?:;|$)/.test(m[2]))
      continue;
    let u;
    try {
      u = new URL(m[1], current);
    } catch {
      throw new GitLabApiError(`GitLab API GET ${route} returned an invalid next-page link`, 200);
    }
    if (!insideApi(c, u) || u.pathname !== current.pathname)
      throw new GitLabApiError(`GitLab API GET ${route} returned a next-page link outside the listing`, 200);
    return u;
  }
  return;
}
async function findPaged2(c, route, first, stop) {
  let url = first;
  for (let page = 1;page <= MAX_PAGES2 && url !== void 0; page++) {
    let { data, headers } = await request2(c, "GET", route, url);
    if (!Array.isArray(data))
      throw new GitLabApiError(`GitLab API GET ${route} returned a non-list`, 200);
    let hit = data.find(stop);
    if (hit !== void 0)
      return hit;
    if (data.length === 0)
      return;
    url = nextPage(c, route, url, headers);
  }
  return;
}
async function upsertMrNote(o) {
  let c = context(o), me = (await request2(c, "GET", "current user", apiUrl(c, "/user"))).data, myId = isObj7(me) ? me.id : void 0;
  if (!isId(myId))
    throw new GitLabApiError("GitLab API GET current user returned no user id", 200);
  let notesPath = `/projects/${o.projectId}/merge_requests/${o.mrIid}/notes`, list = apiUrl(c, notesPath);
  for (let [k, v] of Object.entries({ sort: "asc", order_by: "created_at", per_page: String(PER_PAGE2), page: "1" }))
    list.searchParams.set(k, v);
  let found = await findPaged2(c, "list notes", list, (n) => isObj7(n) && n.system !== !0 && isId(n.id) && typeof n.body === "string" && n.body.startsWith(NOTE_MARKER) && isObj7(n.author) && n.author.id === myId);
  if (isObj7(found) && isId(found.id))
    try {
      return await request2(c, "PUT", "update note", apiUrl(c, `${notesPath}/${found.id}`), { body: o.body }), "updated";
    } catch (e) {
      if (!(e instanceof GitLabApiError) || e.status !== 403 && e.status !== 404)
        throw e;
    }
  return await request2(c, "POST", "create note", apiUrl(c, notesPath), { body: o.body }), "created";
}
function mrNoteBody(r, o) {
  let md = renderMarkdown(r, { flavor: "gitlab", ...o.pinFileChanged !== void 0 ? { pinFileChanged: o.pinFileChanged } : {} });
  return clampMarkdown(md, MAX_NOTE_CHARS);
}

// src/registry/cache.ts
import { constants as fsConstants, mkdir, open as open2, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join as join2 } from "node:path";
import { randomBytes } from "node:crypto";
function defaultCacheDir(env) {
  let xdg = env.XDG_CACHE_HOME;
  return xdg !== void 0 && xdg !== "" ? join2(xdg, "scriptkitty") : join2(homedir(), ".cache", "scriptkitty");
}
function createFsCache(dir, maxBytes = 209715200) {
  return {
    async get(key) {
      let file = join2(dir, sha256Hex(key)), fh;
      try {
        let flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
        fh = await open2(file, flags);
        let st = await fh.stat();
        if (!st.isFile())
          return;
        if (st.size > maxBytes) {
          await fh.close(), fh = void 0, await rm(file, { force: !0 });
          return;
        }
        let buf = new Uint8Array(st.size), off = 0;
        while (off < buf.length) {
          let { bytesRead } = await fh.read(buf, off, buf.length - off, off);
          if (bytesRead === 0)
            return;
          off += bytesRead;
        }
        return buf;
      } catch {
        return;
      } finally {
        await fh?.close().catch(() => {
          return;
        });
      }
    },
    async put(key, data) {
      await mkdir(dir, { recursive: !0, mode: 448 });
      let final = join2(dir, sha256Hex(key)), tmp = `${final}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
      try {
        await writeFile(tmp, data, { mode: 384 }), await rename(tmp, final);
      } catch (e) {
        throw await rm(tmp, { force: !0 }), e;
      }
    }
  };
}

// src/registry/config.ts
import { readFile, realpath as realpath3 } from "node:fs/promises";
import { homedir as homedir2 } from "node:os";
import { join as join3, resolve as resolve2, sep as sep2 } from "node:path";
var DEFAULT_REGISTRY = "https://registry.npmjs.org/", ENV_REF = /\$\{([^}]*)\}/g, ENV_NAME = /^[A-Za-z0-9_]+$/, DEFAULT_ALLOWED_ENV = ["NPM_TOKEN", "NODE_AUTH_TOKEN", "NPM_AUTH_TOKEN", "YARN_NPM_AUTH_TOKEN"];
function loadRegistryConfig(opts) {
  let missing = /* @__PURE__ */ new Set, ignored = /* @__PURE__ */ new Set, allowed = new Set(DEFAULT_ALLOWED_ENV);
  for (let n of (opts.env.SCRIPTKITTY_AUTH_ENV ?? "").split(",")) {
    let t = n.trim();
    if (ENV_NAME.test(t))
      allowed.add(t);
  }
  let expand = (raw) => {
    let ok = !0, out = raw.replace(ENV_REF, (_m, name) => {
      if (!ENV_NAME.test(name)) {
        let base = /^([A-Za-z0-9_]+)(:?[-+?=].*)?$/.exec(name);
        if (base?.[1] !== void 0)
          ignored.add(base[1]);
        return ok = !1, "";
      }
      if (!allowed.has(name))
        return ignored.add(name), ok = !1, "";
      let v = opts.env[name];
      if (v === void 0 || v === "")
        return missing.add(name), ok = !1, "";
      return v;
    });
    return ok && !out.includes("${") ? out : void 0;
  }, npmrcSources = (opts.files.npmrc ?? []).map((t) => parseNpmrc(t, expand)), yarn = opts.files.yarnrc === void 0 ? emptySource() : parseYarnrc(opts.files.yarnrc, expand), project = npmrcSources[0], users = npmrcSources.slice(1), envRegistry = normalizeRegistry(opts.env.NPM_CONFIG_REGISTRY ?? opts.env.npm_config_registry), defaultRegistry = normalizeRegistry(opts.override) ?? envRegistry ?? project?.registry ?? yarn.registry ?? users.find((s) => s.registry !== void 0)?.registry ?? DEFAULT_REGISTRY, scoped = /* @__PURE__ */ new Map;
  for (let s of [...project ? [project] : [], yarn, ...users])
    for (let [scope, url] of s.scopes)
      if (!scoped.has(scope))
        scoped.set(scope, url);
  let creds = /* @__PURE__ */ new Map;
  for (let s of [...project ? [project] : [], yarn, ...users])
    for (let [key, c] of s.creds) {
      let have = creds.get(key) ?? {};
      for (let f of ["token", "auth", "username", "password", "ident"])
        if (have[f] === void 0 && c[f] !== void 0)
          have[f] = c[f];
      creds.set(key, have);
    }
  let httpHosts = /* @__PURE__ */ new Set;
  for (let r of [defaultRegistry, ...scoped.values()]) {
    let u = new URL(r);
    if (u.protocol === "http:")
      httpHosts.add(`${u.hostname}:${u.port || "80"}`);
  }
  let config = {
    registryFor(name) {
      if (name.startsWith("@")) {
        let slash = name.indexOf("/"), scope = slash === -1 ? name : name.slice(0, slash), hit = scoped.get(scope);
        if (hit !== void 0)
          return hit;
      }
      return defaultRegistry;
    },
    authHeaderFor(url) {
      let u;
      try {
        u = new URL(url);
      } catch {
        return;
      }
      if (u.protocol !== "https:" && u.protocol !== "http:")
        return;
      if (u.username !== "" || u.password !== "")
        return;
      let reqPath = u.pathname.endsWith("/") ? u.pathname : `${u.pathname}/`, best;
      for (let [key, cred] of creds) {
        let k = parseKey(key);
        if (k.hostname !== u.hostname)
          continue;
        let reqScheme = u.protocol === "https:" ? "https" : "http";
        if (k.scheme !== void 0 && k.scheme !== reqScheme)
          continue;
        if ((k.port ?? defaultPort(reqScheme)) !== (u.port || defaultPort(reqScheme)))
          continue;
        if (reqScheme === "http" && k.scheme !== "http" && !httpHosts.has(`${u.hostname}:${u.port || "80"}`))
          continue;
        if (!reqPath.startsWith(k.path))
          continue;
        if (best === void 0 || k.path.length > best.len)
          best = { len: k.path.length, cred };
      }
      return best === void 0 ? void 0 : headerFor(best.cred);
    },
    missingEnv: [...missing].sort(),
    ignoredEnv: [...ignored].sort()
  };
  return Object.defineProperty(config, "toString", { value: () => "[RegistryConfig]", enumerable: !1 }), config;
}
var realOr = (p) => realpath3(p).catch(() => resolve2(p)), nonEmpty2 = (s) => s === void 0 || s === "" ? void 0 : s;
async function isInside(file, dir) {
  let [f, d] = await Promise.all([realOr(file), realOr(dir)]);
  return f === d || f.startsWith(d.endsWith(sep2) ? d : d + sep2);
}
function userNpmrcFile(cwd, env) {
  let home = nonEmpty2(env.HOME) ?? nonEmpty2(env.USERPROFILE) ?? homedir2(), homeFile = home === "" ? void 0 : join3(home, ".npmrc"), custom = nonEmpty2(env.NPM_CONFIG_USERCONFIG) ?? nonEmpty2(env.npm_config_userconfig);
  if (custom === void 0)
    return { file: homeFile, notHome: !1 };
  let file = custom === "~" || custom.startsWith("~/") ? join3(home, custom.slice(1)) : resolve2(cwd, custom);
  return { file, notHome: homeFile === void 0 || resolve2(file) !== resolve2(homeFile) };
}
async function readUserNpmrc(cwd, env) {
  let { file } = userNpmrcFile(cwd, env);
  if (file === void 0)
    return;
  if (await isInside(file, cwd))
    return;
  try {
    return await readFile(file, "utf8");
  } catch (e) {
    let code = e.code;
    if (code === "ENOENT" || code === "ENOTDIR")
      return;
    throw new UsageError(`cannot read the user npm config: ${code ?? "error"}`);
  }
}
async function loadRegistryConfigFromDisk(o) {
  let [project, yarnrc, user] = await Promise.all([
    o.projectRead(".npmrc"),
    o.projectRead(".yarnrc.yml"),
    readUserNpmrc(o.cwd, o.env)
  ]), npmrc = [project ?? "", ...user !== void 0 ? [user] : []];
  return loadRegistryConfig({
    files: { npmrc, ...yarnrc !== void 0 ? { yarnrc } : {} },
    env: o.env,
    ...o.override !== void 0 ? { override: o.override } : {}
  });
}
function emptySource() {
  return { scopes: /* @__PURE__ */ new Map, creds: /* @__PURE__ */ new Map };
}
function headerFor(c) {
  if (c.token !== void 0 && c.token !== "")
    return `Bearer ${c.token}`;
  if (c.auth !== void 0 && c.auth !== "")
    return `Basic ${c.auth}`;
  if (c.ident !== void 0 && c.ident !== "")
    return `Basic ${Buffer.from(c.ident).toString("base64")}`;
  if (c.username !== void 0 && c.password !== void 0) {
    let pw = Buffer.from(c.password, "base64").toString("utf8");
    return `Basic ${Buffer.from(`${c.username}:${pw}`).toString("base64")}`;
  }
  return;
}
function normalizeRegistry(raw) {
  if (raw === void 0)
    return;
  let t = raw.trim();
  if (t === "")
    return;
  let u;
  try {
    u = new URL(t);
  } catch {
    return;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:")
    return;
  if (u.username !== "" || u.password !== "")
    return;
  let s = u.href;
  return s.endsWith("/") ? s : `${s}/`;
}
function defaultPort(scheme) {
  return scheme === "https" ? "443" : "80";
}
function credKey(raw) {
  let t = raw.trim(), m = /^(?:(https?):)?\/\/([^/?#]*)(\/[^?#]*)?$/i.exec(t);
  if (m === null || m[2] === void 0 || m[2].includes("@"))
    return;
  let scheme = m[1]?.toLowerCase() ?? "", port = /:(\d+)$/.exec(m[2])?.[1] ?? "", u;
  try {
    u = new URL(`https://${m[2]}${m[3] ?? "/"}`);
  } catch {
    return;
  }
  if (u.hostname === "")
    return;
  let path = u.pathname.endsWith("/") ? u.pathname : `${u.pathname}/`;
  return `${scheme}	${u.hostname}	${port}	${path}`;
}
function parseKey(key) {
  let [scheme = "", hostname = "", port = "", path = "/"] = key.split("\t"), out = { hostname, path };
  if (scheme === "http" || scheme === "https")
    out.scheme = scheme;
  if (port !== "")
    out.port = port;
  return out;
}
function stripInlineComment(v) {
  let quote = "";
  for (let i = 0;i < v.length; i++) {
    let ch = v[i];
    if (quote !== "") {
      if (ch === quote)
        quote = "";
    } else if (ch === '"' || ch === "'")
      quote = ch;
    else if ((ch === "#" || ch === ";") && i > 0 && /\s/.test(v[i - 1]))
      return v.slice(0, i).trimEnd();
  }
  return v;
}
function unquote(v) {
  if (v.length >= 2 && (v[0] === '"' && v.endsWith('"') || v[0] === "'" && v.endsWith("'")))
    return v.slice(1, -1);
  return v;
}
function parseNpmrc(text, expand) {
  let s = emptySource();
  for (let line of text.split(/\r?\n/)) {
    let t = line.trim();
    if (t === "" || t.startsWith("#") || t.startsWith(";"))
      continue;
    let eq = t.indexOf("=");
    if (eq <= 0)
      continue;
    let key = t.slice(0, eq).trim(), value = expand(unquote(stripInlineComment(t.slice(eq + 1).trim())));
    if (value === void 0)
      continue;
    if (key === "registry") {
      let r = normalizeRegistry(value);
      if (r !== void 0)
        s.registry = r;
    } else if (key.startsWith("@") && key.endsWith(":registry")) {
      let r = normalizeRegistry(value);
      if (r !== void 0)
        s.scopes.set(key.slice(0, -9), r);
    } else if (key.startsWith("//")) {
      let colon = key.lastIndexOf(":");
      if (colon <= 1)
        continue;
      let field = key.slice(colon + 1), k = credKey(key.slice(0, colon));
      if (k === void 0)
        continue;
      let cred = s.creds.get(k) ?? {};
      if (field === "_authToken")
        cred.token = value;
      else if (field === "_auth")
        cred.auth = value;
      else if (field === "username")
        cred.username = value;
      else if (field === "_password")
        cred.password = value;
      else
        continue;
      s.creds.set(k, cred);
    }
  }
  return s;
}
function isRecord3(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function str(v) {
  return typeof v === "string" ? v : void 0;
}
function parseYarnrc(text, expand) {
  let s = emptySource(), doc;
  try {
    doc = $parse(text, { maxAliasCount: 0, logLevel: "silent" });
  } catch {
    return s;
  }
  if (!isRecord3(doc))
    return s;
  let addCred = (url, c) => {
    if (url === void 0)
      return;
    let k = credKey(url);
    if (k === void 0)
      return;
    let cred = s.creds.get(k) ?? {}, tok = str(c.npmAuthToken), ident = str(c.npmAuthIdent), t = tok === void 0 ? void 0 : expand(tok), i = ident === void 0 ? void 0 : expand(ident);
    if (t !== void 0)
      cred.token = t;
    if (i !== void 0)
      cred.ident = i;
    s.creds.set(k, cred);
  }, rawServer = str(doc.npmRegistryServer), server = rawServer === void 0 ? void 0 : normalizeRegistry(expand(rawServer));
  if (server !== void 0)
    s.registry = server;
  addCred(server ?? DEFAULT_REGISTRY, doc);
  let scopes = doc.npmScopes;
  if (isRecord3(scopes))
    for (let [scope, v] of Object.entries(scopes)) {
      if (!isRecord3(v))
        continue;
      let raw = str(v.npmRegistryServer), url = raw === void 0 ? void 0 : normalizeRegistry(expand(raw));
      if (url !== void 0)
        s.scopes.set(`@${scope}`, url);
      addCred(url ?? server ?? DEFAULT_REGISTRY, v);
    }
  let regs = doc.npmRegistries;
  if (isRecord3(regs)) {
    for (let [url, v] of Object.entries(regs))
      if (isRecord3(v))
        addCred(url, v);
  }
  return s;
}

// src/report/location.ts
var SCHEME_OR_DRIVE_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
function safeSegments(p) {
  let posix = p.replace(/\\/g, "/");
  if (posix.startsWith("/") || SCHEME_OR_DRIVE_RE.test(posix))
    return;
  let parts = posix.split("/").filter((s) => s !== "" && s !== ".");
  if (parts.length === 0 || parts.includes(".."))
    return;
  return parts;
}
function findingLocation(f, r) {
  let own = f.kind === "STALE_PIN" || f.lockfile === void 0 ? void 0 : safeSegments(f.lockfile), first = f.kind !== "STALE_PIN" && r.lockfiles[0] !== void 0 ? safeSegments(r.lockfiles[0].path) : void 0, segs = own ?? first ?? [PIN_FILENAME], line = own !== void 0 && f.line !== void 0 && Number.isInteger(f.line) && f.line >= 1 ? f.line : 1;
  return { segments: segs.map((s) => sanitizeText(s, 200)), line };
}
function findingFingerprint(f, extra) {
  let path = f.lockfile === void 0 ? "" : safeSegments(f.lockfile)?.join("/") ?? f.lockfile, parts = [f.kind, f.name, f.version ?? null, path];
  if (extra !== void 0)
    parts.push(extra);
  return sha256Hex(canonicalJson(parts));
}
function sarifText(s) {
  return s.replace(/[\\[\]]/g, (c) => `\\${c}`).replace(/[{}]/g, (c) => c + c);
}
function defang(s) {
  return s.replace(/[[\]<>]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
function findingSubject(f) {
  return `${sanitizeText(f.kind)} ${sanitizeText(f.name, 120)}${f.version !== void 0 ? `@${sanitizeText(f.version, 120)}` : ""}`;
}

// src/report/gitlab.ts
var LEVEL = { high: "critical", warn: "minor", info: "info" };
function renderGitlab(r) {
  let seen = /* @__PURE__ */ new Map, out = r.findings.map((f) => {
    let fingerprint = findingFingerprint(f), n = seen.get(fingerprint) ?? 0;
    if (seen.set(fingerprint, n + 1), n > 0)
      fingerprint = findingFingerprint(f, n);
    let loc = findingLocation(f, r);
    return {
      description: defang(`${findingSubject(f)}: ${sanitizeText(f.detail)}`),
      check_name: f.kind,
      fingerprint,
      severity: LEVEL[SEVERITY[f.kind]],
      location: { path: loc.segments.join("/"), lines: { begin: loc.line } }
    };
  });
  return JSON.stringify(out, null, 2) + `
`;
}

// src/report/json.ts
function renderJson(r) {
  return JSON.stringify(r, null, 2) + `
`;
}

// src/report/sarif.ts
var HELP_URI = "https://github.com/ahmadjehad2000/scriptkitty#what-it-flags-on-every-pr", RULES = {
  CHANGED_APPROVED: "An approved package's install-time code changed",
  NEW_SCRIPTED: "A new dependency brings an install script",
  UNVERIFIABLE: "git / tarball / file / patched source, or a fetch scriptkitty can't vouch for",
  PENDING: "Scripted package that nobody has reviewed yet",
  PM_APPROVED_UNPINNED: "The package manager approves this install script but no scriptkitty pin covers it",
  STALE_PIN: "A pin names a package that is no longer in the lockfile",
  INCOMPLETE: "Install scripts could not be fully analysed for this package"
}, KINDS = Object.keys(RULES), LEVEL2 = { high: "error", warn: "warning", info: "note" };
function renderSarif(r) {
  let results = r.findings.map((f) => {
    let loc = findingLocation(f, r), uri = loc.segments.map((s) => encodeURIComponent(s).replace(/%40/g, "@")).join("/");
    return {
      ruleId: f.kind,
      ruleIndex: KINDS.indexOf(f.kind),
      level: LEVEL2[SEVERITY[f.kind]],
      message: { text: sarifText(`${findingSubject(f)} — ${sanitizeText(f.detail)}`) },
      locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: loc.line } } }],
      partialFingerprints: { "scriptkitty/v1": findingFingerprint(f) }
    };
  }), sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "scriptkitty",
            version: sanitizeText(r.tool.version, 40),
            informationUri: "https://github.com/ahmadjehad2000/scriptkitty",
            rules: KINDS.map((k) => ({
              id: k,
              shortDescription: { text: RULES[k] },
              helpUri: HELP_URI,
              defaultConfiguration: { level: LEVEL2[SEVERITY[k]] }
            }))
          }
        },
        results
      }
    ]
  };
  return JSON.stringify(sarif, null, 2) + `
`;
}

// src/report/validate.ts
var PMS = ["npm", "pnpm", "yarn-classic", "yarn-berry", "bun", "deno"], SEVERITIES = ["high", "warn", "info"], SUMMARY_KEYS = ["deps", "scripted", "changed", "new", "unverifiable", "pending", "incomplete"];
function q2(s) {
  let c = s.length > 60 ? `${s.slice(0, 59)}…` : s;
  return JSON.stringify(c);
}
function fail(path, msg) {
  throw new UsageError(`invalid report at ${path}: ${msg}`);
}
function obj(x, path) {
  if (typeof x !== "object" || x === null || Array.isArray(x))
    fail(path, "expected object");
  return x;
}
function keys(o, path, required, optional = []) {
  for (let k of Object.keys(o))
    if (!required.includes(k) && !optional.includes(k))
      fail(path, `unknown key ${q2(k)}`);
  for (let k of required)
    if (!Object.prototype.hasOwnProperty.call(o, k))
      fail(path, `missing key ${q2(k)}`);
}
function str2(v, path) {
  if (typeof v !== "string")
    fail(path, "expected string");
  return v;
}
function count(v, path) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
    fail(path, "expected non-negative integer");
  return v;
}
function validateReport(x) {
  let top = obj(x, "report");
  if (keys(top, "report", ["schemaVersion", "tool", "lockfiles", "summary", "findings"], ["meta"]), top.schemaVersion !== 1)
    fail("report.schemaVersion", "expected 1");
  let tool = obj(top.tool, "report.tool");
  if (keys(tool, "report.tool", ["name", "version"]), tool.name !== "scriptkitty")
    fail("report.tool.name", 'expected "scriptkitty"');
  if (str2(tool.version, "report.tool.version"), !Array.isArray(top.lockfiles))
    fail("report.lockfiles", "expected array");
  top.lockfiles.forEach((l, i) => {
    let p = `report.lockfiles[${i}]`, lo = obj(l, p);
    if (keys(lo, p, ["path", "pm"]), str2(lo.path, `${p}.path`), !PMS.includes(lo.pm))
      fail(`${p}.pm`, "unknown package manager");
  });
  let sum = obj(top.summary, "report.summary");
  keys(sum, "report.summary", SUMMARY_KEYS);
  for (let k of SUMMARY_KEYS)
    count(sum[k], `report.summary.${k}`);
  if (!Array.isArray(top.findings))
    fail("report.findings", "expected array");
  if (top.findings.forEach((f, i) => {
    let p = `report.findings[${i}]`, fo = obj(f, p);
    if (keys(fo, p, ["kind", "severity", "name", "detail"], ["version", "fromVersion", "lockfile", "line", "digest", "opaque"]), typeof fo.kind !== "string" || !Object.prototype.hasOwnProperty.call(SEVERITY, fo.kind))
      fail(`${p}.kind`, "unknown finding kind");
    if (!SEVERITIES.includes(fo.severity))
      fail(`${p}.severity`, "unknown severity");
    if (fo.severity !== SEVERITY[fo.kind])
      fail(`${p}.severity`, "does not match kind");
    str2(fo.name, `${p}.name`), str2(fo.detail, `${p}.detail`);
    for (let k of ["version", "fromVersion", "lockfile", "digest"])
      if (fo[k] !== void 0)
        str2(fo[k], `${p}.${k}`);
    if (fo.line !== void 0 && (typeof fo.line !== "number" || !Number.isSafeInteger(fo.line) || fo.line < 1))
      fail(`${p}.line`, "expected positive integer");
    if (fo.opaque !== void 0 && typeof fo.opaque !== "boolean")
      fail(`${p}.opaque`, "expected boolean");
  }), top.meta !== void 0) {
    let m = obj(top.meta, "report.meta");
    if (keys(m, "report.meta", [], ["pinFileChanged"]), m.pinFileChanged !== void 0 && typeof m.pinFileChanged !== "boolean")
      fail("report.meta.pinFileChanged", "expected boolean");
  }
  return top;
}

// src/cli.ts
function defaultIo() {
  return {
    stdout: (s) => {
      process.stdout.write(s);
    },
    stderr: (s) => {
      process.stderr.write(s);
    },
    cwd: process.cwd(),
    env: process.env,
    isTTY: process.stdout.isTTY === !0
  };
}
var HELP = `scriptkitty ${VERSION}

Usage: scriptkitty <command> [options]

Commands:
  check                 report new or changed install-time code in the lockfile
  init                  pin the package manager's current approvals, list the rest as pending
  approve <pkg...>      pin the current install-time code of these packages
  revoke <pkg...>       remove the pins of these packages
  explain <pkg>         show scripts, launched files, digests and pin status
  gitlab-note           create or update the merge request note in GitLab CI (needs
                        SCRIPTKITTY_GITLAB_TOKEN; without it, prints a notice and exits 0)

check options:
  --base <ref>              compare against a git ref; in CI pass --base <base sha>. Its .npmrc and
                            .yarnrc.yml configure the registry. Without a base, unapproved install
                            scripts only warn (PENDING, not in the default --fail-on set)
  --base-lockfile <path>    compare against a lockfile on disk; it has no base approvals, so
                            package-manager approvals are ignored
  --format text|json|sarif|gitlab  output format (default text)
  --fail-on[=list]          exit 1 on these findings: changed,new,unverifiable,pending,incomplete,
                            any, none (bare: changed,new,unverifiable); incomplete analysis exits 3
  --lockfile <path>         analyse only this detected lockfile
  --output <file>           write the report to a file instead of stdout
  --deep                    download every registry tarball, ignoring script hints

init options:
  --deep                    download every registry tarball, ignoring script hints

gitlab-note options:
  --report <file>           a report written by check --format json
                            (reads CI_API_V4_URL, CI_PROJECT_ID, CI_MERGE_REQUEST_IID)

approve options:
  --note <text>             record a note with the pin

Common options:
  --registry <url>          default registry (check, init, approve, explain)
  --offline                 use only the local cache (check, init, approve, explain)
  --version                 print the version
  --help                    print this help

Exit codes: 0 ok, 1 policy failure, 2 usage or configuration error, 3 incomplete under --fail-on.
`, NET = { registry: "value", offline: "bool" }, COMMANDS = {
  check: {
    flags: {
      ...NET,
      base: "value",
      "base-lockfile": "value",
      format: "value",
      "fail-on": "optional",
      lockfile: "value",
      output: "value",
      deep: "bool"
    },
    min: 0,
    max: 0
  },
  init: { flags: { ...NET, deep: "bool" }, min: 0, max: 0 },
  approve: { flags: { ...NET, note: "value" }, min: 1, max: 1 / 0 },
  revoke: { flags: {}, min: 1, max: 1 / 0 },
  explain: { flags: { ...NET }, min: 1, max: 1 },
  "gitlab-note": { flags: { report: "value" }, min: 0, max: 0 }
}, has5 = (o, k) => Object.prototype.hasOwnProperty.call(o, k), q3 = (s) => sanitizeText(quoteClip(s)), t = (s) => sanitizeText(s);
function parseArgs(cmd, argv) {
  let spec = COMMANDS[cmd], flags = /* @__PURE__ */ new Map, positionals = [];
  for (let i = 0;i < argv.length; i++) {
    let a = argv[i];
    if (a === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!a.startsWith("-") || a === "-") {
      positionals.push(a);
      continue;
    }
    let eq = a.indexOf("="), name = a.startsWith("--") ? a.slice(2, eq < 0 ? void 0 : eq) : "", kind = name !== "" && has5(spec.flags, name) ? spec.flags[name] : void 0;
    if (kind === void 0)
      throw new UsageError(`unknown option ${q3(eq < 0 ? a : a.slice(0, eq))} for ${cmd}`);
    if (flags.has(name))
      throw new UsageError(`--${name} given more than once`);
    let value;
    if (eq >= 0) {
      if (kind === "bool")
        throw new UsageError(`--${name} takes no value`);
      value = a.slice(eq + 1);
    } else if (kind === "bool")
      value = !0;
    else if (kind === "optional") {
      let next = argv[i + 1];
      value = next !== void 0 && !next.startsWith("-") ? (i++, next) : !0;
    } else {
      let next = argv[++i];
      if (next === void 0)
        throw new UsageError(`--${name} needs a value`);
      value = next;
    }
    flags.set(name, value);
  }
  if (positionals.length < spec.min)
    throw new UsageError(`${cmd} needs at least ${spec.min} package name`);
  if (positionals.length > spec.max)
    throw new UsageError(`unexpected argument ${q3(positionals[spec.max])} for ${cmd}`);
  return { flags, positionals };
}
var str3 = (a, k) => {
  let v = a.flags.get(k);
  return typeof v === "string" ? v : void 0;
}, bool = (a, k) => a.flags.get(k) === !0;
function emit(write, lines) {
  if (lines.length > 0)
    write(lines.map(guardLine).join(`
`) + `
`);
}
async function machineConfig(io) {
  let userNpmrc = await readUserNpmrc(io.cwd, io.env), { notHome } = userNpmrcFile(io.cwd, io.env);
  return { env: io.env, ...userNpmrc !== void 0 ? { userNpmrc } : {}, ...notHome ? { userConfigNotHome: !0 } : {} };
}
async function makeClient(io, a, projectRead, deps) {
  let override = str3(a, "registry"), cfg = await loadRegistryConfigFromDisk({ cwd: io.cwd, env: io.env, projectRead, ...override !== void 0 ? { override } : {} }), warn = [];
  if (cfg.missingEnv.length > 0)
    warn.push(`warning: auth env vars not set (their registry credentials are not sent): ${t(cfg.missingEnv.join(", "))}`);
  if (cfg.ignoredEnv.length > 0)
    warn.push(`warning: auth env var references ignored: ${t(cfg.ignoredEnv.join(", "))} (not allowlisted; list them in SCRIPTKITTY_AUTH_ENV)`);
  return emit(io.stderr, warn), (deps.createClient ?? createRegistryClient)(cfg, { cache: createFsCache(defaultCacheDir(io.env)), offline: bool(a, "offline") });
}
function noMatch(what, name) {
  let hint = name.lastIndexOf("@") > 0 ? "; pass the package name without a version" : "";
  return new UsageError(`${what}: ${q3(name)}${hint}`);
}
async function atomicWrite(dir, name, text, label) {
  let tmp = path8.join(dir, `.${name}.${randomBytes2(6).toString("hex")}.tmp`);
  try {
    await writeFile2(tmp, text, { mode: 420, flag: "wx" }), await rename2(tmp, path8.join(dir, name));
  } catch (e) {
    throw await rm2(tmp, { force: !0 }), new UsageError(`cannot write ${label}: ${errCode(e)}`);
  }
}
var errCode = (e) => e.code ?? "error";
async function baseLockfileReader(io, file, head, headExists, lockfile) {
  let abs = path8.resolve(io.cwd, file), content;
  try {
    if ((await stat3(abs)).size > MAX_FILE_BYTES)
      throw new UsageError(`--base-lockfile ${q3(file)} is too large`);
    content = await readFile2(abs, "utf8");
  } catch (e) {
    if (e instanceof UsageError)
      throw e;
    throw new UsageError(`cannot read --base-lockfile ${q3(file)}: ${errCode(e)}`);
  }
  let names = (await detectLockfiles(head, headExists)).map((l) => l.path);
  if (lockfile !== void 0)
    names = names.filter((n) => n === lockfile);
  if (names.length > 1)
    throw new UsageError(`--base-lockfile is ambiguous with several lockfiles (${names.map(q3).join(", ")}); pass --lockfile`);
  let detected = new Set(names);
  return {
    read: Object.assign(async (rel) => detected.has(rel) ? content : void 0, {
      list: async (dir) => dir === "" ? names.map((name) => ({ name, kind: "file" })) : void 0
    }),
    exists: async (rel) => detected.has(rel)
  };
}
async function check(io, a, deps) {
  let format = str3(a, "format") ?? "text";
  if (!["text", "json", "sarif", "gitlab"].includes(format))
    throw new UsageError(`unknown format ${q3(format)}; expected text, json, sarif or gitlab`);
  let failOn = parseFailOn(a.flags.get("fail-on")), baseRef = str3(a, "base"), baseFile = str3(a, "base-lockfile");
  if (baseRef !== void 0 && baseFile !== void 0)
    throw new UsageError("--base and --base-lockfile cannot be used together");
  let lockfile = str3(a, "lockfile"), output = str3(a, "output"), outAbs = output === void 0 ? void 0 : path8.resolve(io.cwd, output);
  if (output !== void 0 && outAbs !== void 0) {
    if (!await stat3(path8.dirname(outAbs)).then((st) => st.isDirectory(), () => !1))
      throw new UsageError(`cannot write --output ${q3(output)}: parent directory does not exist`);
  }
  let head = fsReader(io.cwd), headExists = fsExists(io.cwd), base, projectRead = head;
  if (baseRef !== void 0)
    base = gitReader(io.cwd, baseRef), projectRead = base.read;
  else if (baseFile !== void 0)
    base = await baseLockfileReader(io, baseFile, head, headExists, lockfile);
  if (base === void 0 && failOn.size > 0 && !failOn.has("PENDING"))
    emit(io.stderr, [
      "note: no --base given, so unapproved install scripts are reported as PENDING, which this --fail-on does not fail on; in CI pass --base <base sha>"
    ]);
  let client = await makeClient(io, a, projectRead, deps), committed = base === void 0 ? void 0 : await gitHeadReader(io.cwd), report = await runCheck({
    head,
    headExists,
    client,
    machine: await machineConfig(io),
    ...base !== void 0 ? { base: base.read, baseExists: base.exists } : {},
    ...committed !== void 0 ? { headCommitted: committed.read } : {},
    ...lockfile !== void 0 ? { lockfile } : {},
    deep: bool(a, "deep")
  });
  deps.onReport?.(report), emit(io.stderr, report.findings.filter((f) => f.kind === "INCOMPLETE" && f.detail.startsWith("integrity: integrity mismatch")).map((f) => `error: ${t(f.name)}@${t(f.version ?? "")} (${t(f.lockfile ?? "")}${f.line !== void 0 ? `:${f.line}` : ""}): tarball integrity mismatch: the bytes served do not match the lockfile integrity (possible tampering)`));
  let analysed = new Set(report.lockfiles.map((l) => l.path)), names = [.../* @__PURE__ */ new Set([...registeredAdapters().flatMap((x) => x.filenames), "bun.lockb"])], missed = ((baseRef === void 0 ? void 0 : await trackedLockfiles(io.cwd, names).catch(() => {
    return;
  })) ?? []).filter((p) => !analysed.has(p)).sort();
  if (missed.length > 0) {
    let shown = missed.slice(0, 10).map((p) => sanitizeText(p, 200)), more = missed.length > shown.length ? ` and ${missed.length - shown.length} more` : "";
    emit(io.stderr, [`note: lockfiles in this repository that this run did not analyse (scriptkitty reads the lockfiles at the root only): ${shown.join(", ")}${more}`]);
  }
  let color = output === void 0 && io.isTTY === !0 && !io.env.NO_COLOR, text = format === "json" ? renderJson(report) : format === "sarif" ? renderSarif(report) : format === "gitlab" ? renderGitlab(report) : renderText(report, { color });
  if (output === void 0 || outAbs === void 0)
    io.stdout(text);
  else
    await atomicWrite(path8.dirname(outAbs), path8.basename(outAbs), text, `--output ${q3(output)}`);
  return exitCode(report.findings, failOn);
}
async function writePins(io, pins) {
  let text = serializePins(pins);
  try {
    parsePins(text);
  } catch (e) {
    throw new UsageError(`refusing to write ${PIN_FILENAME}: ${e instanceof Error ? e.message : String(e)}`);
  }
  await atomicWrite(io.cwd, PIN_FILENAME, text, PIN_FILENAME);
}
var id = (a) => `${t(a.pkg.name)}@${t(a.pkg.version)}`;
function mutableSourceWarning(a) {
  let p = a.pkg;
  if (p.source !== "tarball" || p.integrity !== void 0 && p.integrity !== "" || p.contentId !== void 0)
    return;
  if (p.resolved === void 0 || !/^https?:\/\//i.test(p.resolved))
    return;
  return `warning: ${id(a)}: no integrity in the lockfile; the pin binds only the URL, whose content can change`;
}
var where = (a) => `${t(a.pkg.lockfile)}${a.pkg.line !== void 0 ? `:${a.pkg.line}` : ""}`;
async function init(io, a, deps) {
  let head = fsReader(io.cwd), client = await makeClient(io, a, head, deps), { pins, pending } = await runInit({ head, headExists: fsExists(io.cwd), client, now: /* @__PURE__ */ new Date, deep: bool(a, "deep"), machine: await machineConfig(io) });
  await writePins(io, pins);
  let nReg = Object.values(pins.registry).reduce((n, l) => n + l.length, 0), nSrc = Object.keys(pins.sources).length, reason = (p) => p.incomplete !== void 0 ? `incomplete: ${t(p.incomplete)}` : p.pkg.source !== "registry" ? `${p.pkg.source} source` : "install scripts, not approved";
  return emit(io.stdout, [
    `wrote ${PIN_FILENAME}: ${nReg} registry digest(s), ${nSrc} source pin(s)`,
    pending.length === 0 ? "0 pending" : `${pending.length} pending:`,
    ...pending.map((p) => `  ${id(p)} (${where(p)}) — ${reason(p)}`)
  ]), 0;
}
async function approve(io, a, deps) {
  let names = [...new Set(a.positionals)], note = str3(a, "note"), noteWhy = note === void 0 ? void 0 : checkNote(note);
  if (noteWhy !== void 0)
    throw new UsageError(`invalid note: ${noteWhy}`);
  let head = fsReader(io.cwd), client = await makeClient(io, a, head, deps), { analyzed, pins } = await analyzeNames({ head, headExists: fsExists(io.cwd), client, names, machine: await machineConfig(io) }), now = /* @__PURE__ */ new Date, next = pins, done = [];
  for (let name of names) {
    let entries = analyzed.filter((x) => x.pkg.name === name), broken = entries.find((x) => x.pkg.source === "registry" && x.incomplete !== void 0);
    if (broken !== void 0)
      throw new UsageError(`cannot analyse ${q3(`${name}@${broken.pkg.version}`)}: ${broken.incomplete}`);
    let scripted = entries.filter((x) => x.pkg.source !== "registry" || x.fp !== void 0);
    if (scripted.length === 0)
      throw noMatch("not an install-script package", name);
    for (let x of scripted)
      next = addPin(next, x, now, note), done.push(x);
  }
  await writePins(io, next);
  let warn = [], lines = /* @__PURE__ */ new Set;
  for (let x of done) {
    if (x.fp?.opaque === !0)
      warn.push(`warning: ${id(x)}: launched files unknown; approving pins the whole tarball`);
    let mutable = mutableSourceWarning(x);
    if (mutable !== void 0)
      warn.push(mutable);
    lines.add(`approved ${id(x)} ${x.fp !== void 0 ? `digest ${x.fp.digest.slice(0, 12)}` : `${x.pkg.source} source`}`);
  }
  return emit(io.stderr, [...new Set(warn)]), emit(io.stdout, [...lines]), 0;
}
async function readPins(io) {
  let text = await fsReader(io.cwd)(PIN_FILENAME);
  return text === void 0 ? emptyPins() : parsePins(text);
}
async function revoke(io, a) {
  let names = [...new Set(a.positionals)], pins = await readPins(io);
  for (let name of names) {
    if (!hasPin(pins, name))
      throw noMatch("no pin for", name);
    pins = revokePins(pins, name);
  }
  return await writePins(io, pins), emit(io.stdout, names.map((n) => `revoked ${t(n)}`)), 0;
}
var MAX_SCRIPT = 65536;
function scriptBody(v) {
  let shown = v.replace(/ {8,}/g, (m) => `[${m.length} spaces]`), body = sanitizeText(shown, MAX_SCRIPT);
  return sanitizeText(shown, Number.MAX_SAFE_INTEGER).length > MAX_SCRIPT ? `${body} (truncated, ${v.length} chars)` : body;
}
function explainEntry(x, pins) {
  let { pkg } = x, out = [`${id(x)} (${where(x)})`, `  source: ${pkg.source}`];
  if (out.push(`  scripted: ${x.scripted === !0 ? "yes" : x.scripted === !1 ? "no" : "unknown"}`), x.incomplete !== void 0)
    out.push(`  incomplete: ${t(x.incomplete)}`);
  if (x.fp !== void 0) {
    let scripts = Object.entries(x.fp.scripts);
    out.push(scripts.length === 0 ? "  scripts: none" : "  scripts:");
    for (let [k, v] of scripts)
      out.push(`    ${t(k)}: ${scriptBody(v ?? "")}`);
    let launched = Object.entries(x.fp.launched);
    out.push(launched.length === 0 ? "  launched: none" : "  launched:");
    for (let [p, h] of launched)
      out.push(`    ${t(p)} ${h === "missing" ? "missing" : `sha256 ${t(h)}`}`);
    out.push(`  digest: ${x.fp.digest}`, `  opaque: ${x.fp.opaque ? "yes" : "no"}`);
  }
  if (x.fallback !== void 0)
    out.push(`  fallback: whole ${x.fallback} (${t(x.fallbackReason ?? "")})`);
  if (x.manifestMismatch === !0)
    out.push("  manifest mismatch: the registry manifest's install scripts differ from the tarball's");
  if (pkg.registryNote !== void 0)
    out.push(`  note: ${t(pkg.registryNote)}`);
  let reg = has5(pins.registry, pkg.name) ? pins.registry[pkg.name] : void 0, src = has5(pins.sources, pkg.name) ? pins.sources[pkg.name] : void 0;
  if (reg !== void 0) {
    let status = x.fp === void 0 ? "no digest to compare" : isDigestPinned(pins, pkg.name, x.fp.digest) ? "digest approved" : "digest not approved";
    out.push(`  pin: ${status}; approved digests:`);
    for (let e of reg) {
      let line = `    ${e.digest} firstVersion ${t(e.firstVersion)} approvedAt ${t(e.approvedAt)}`;
      if (e.opaque === !0)
        line += " opaque";
      if (e.note !== void 0)
        line += ` note ${q3(e.note)}`;
      out.push(line);
    }
  }
  if (src !== void 0)
    out.push(`  pin: ${src.source} ${t(src.ref)} (${isSourcePinned(pins, pkg) ? "matches" : "does not match"})`);
  if (reg === void 0 && src === void 0)
    out.push("  pin: none");
  return out;
}
async function explain(io, a, deps) {
  let name = a.positionals[0], head = fsReader(io.cwd), client = await makeClient(io, a, head, deps), { analyzed, pins } = await analyzeNames({ head, headExists: fsExists(io.cwd), client, names: [name], machine: await machineConfig(io) });
  if (analyzed.length === 0)
    throw noMatch("not in the lockfile", name);
  return emit(io.stderr, [...new Set(analyzed.map(mutableSourceWarning).filter((w) => w !== void 0))]), emit(io.stdout, analyzed.flatMap((x) => explainEntry(x, pins))), 0;
}
async function gitlabNote(io, a, deps) {
  let file = str3(a, "report");
  if (file === void 0)
    throw new UsageError("gitlab-note needs --report <file> (written by check --format json)");
  let token = io.env.SCRIPTKITTY_GITLAB_TOKEN;
  if (token === void 0 || token === "")
    return emit(io.stdout, ["skipping MR note: SCRIPTKITTY_GITLAB_TOKEN is not set (the Code Quality report still shows the findings)"]), 0;
  let iid = io.env.CI_MERGE_REQUEST_IID;
  if (iid === void 0 || iid === "")
    return emit(io.stdout, ["skipping MR note: not a merge request pipeline (CI_MERGE_REQUEST_IID is not set)"]), 0;
  let api = io.env.CI_API_V4_URL, projectId = io.env.CI_PROJECT_ID;
  if (api === void 0 || api === "")
    throw new UsageError("gitlab-note needs CI_API_V4_URL");
  if (projectId === void 0 || projectId === "")
    throw new UsageError("gitlab-note needs CI_PROJECT_ID");
  let abs = path8.resolve(io.cwd, file), text;
  try {
    if ((await stat3(abs)).size > MAX_FILE_BYTES)
      throw new UsageError(`--report ${q3(file)} is too large`);
    text = await readFile2(abs, "utf8");
  } catch (e) {
    if (e instanceof UsageError)
      throw e;
    throw new UsageError(`cannot read --report ${q3(file)}: ${errCode(e)}`);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new UsageError(`--report ${q3(file)} is not valid JSON`);
  }
  let report = validateReport(json), base = io.env.CI_MERGE_REQUEST_DIFF_BASE_SHA, pinChanged = base === void 0 || base === "" ? void 0 : await pinFileChanged(io.cwd, base).catch(() => {
    return;
  }), result = await upsertMrNote({
    api,
    projectId,
    mrIid: /^[1-9][0-9]{0,15}$/.test(iid) ? Number(iid) : 0,
    token,
    body: mrNoteBody(report, pinChanged !== void 0 ? { pinFileChanged: pinChanged } : {}),
    ...deps.fetch !== void 0 ? { fetch: deps.fetch } : {}
  });
  return emit(io.stdout, [`${result} MR note`]), 0;
}
var RUN = {
  check,
  init,
  approve,
  revoke,
  explain,
  "gitlab-note": gitlabNote
};
async function dispatch(argv, io, deps) {
  let first = argv[0];
  if (first === "--version")
    return io.stdout(`${VERSION}
`), 0;
  let end = argv.indexOf("--"), opts = end < 0 ? argv : argv.slice(0, end);
  if (first === void 0 || opts.includes("--help") || opts.includes("-h"))
    return io.stdout(HELP), 0;
  if (!has5(COMMANDS, first))
    throw new UsageError(`unknown command ${q3(first)}; see --help`);
  let cmd = first;
  return RUN[cmd](io, parseArgs(cmd, argv.slice(1)), deps);
}
async function main(argv, io = defaultIo(), deps = {}) {
  try {
    return await dispatch(argv, io, deps);
  } catch (e) {
    if (e instanceof UsageError || e instanceof LockfileError || e instanceof PinFileError || e instanceof GitLabApiError)
      emit(io.stderr, [`error: ${sanitizeText(e.message, 1000)}`]);
    else if (io.stderr(`internal error
`), io.env.SCRIPTKITTY_DEBUG === "1") {
      let stack = e instanceof Error ? e.stack ?? e.message : String(e);
      emit(io.stderr, stack.split(`
`).map((l) => sanitizeText(l, 1000)));
    }
    return 2;
  }
}

// action/src/main.ts
var MAX_SUMMARY_CHARS = 1e6;

class ActionError extends Error {
  name = "ActionError";
}
function command(ctx, kind, msg) {
  let data = sanitizeText(msg, 2000).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  ctx.stdout(`::${kind}::${data}
`);
}
var input = (ctx, name) => (ctx.env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
async function setOutput(ctx, name, value) {
  let file = ctx.env.GITHUB_OUTPUT;
  if (file !== void 0 && file !== "")
    await appendFile(file, `${name}=${value}
`);
}
async function addSummary(ctx, md) {
  let file = ctx.env.GITHUB_STEP_SUMMARY;
  if (file !== void 0 && file !== "")
    await appendFile(file, clampMarkdown(md, MAX_SUMMARY_CHARS));
}
function outFile(ctx, cwd, name, fallback) {
  let temp = ctx.env.RUNNER_TEMP || tmpdir(), file = path9.resolve(temp, input(ctx, name) || fallback), rel = path9.relative(cwd, file);
  if (!(rel === ".." || rel.startsWith(`..${path9.sep}`) || path9.isAbsolute(rel)))
    throw new ActionError(`${name} must be outside the checkout (it is resolved against RUNNER_TEMP)`);
  return file;
}
var DEFAULT_FAIL_ON = "changed,new,unverifiable";
function failOnInput(ctx) {
  let raw = input(ctx, "fail-on");
  return raw === "" && (input(ctx, "mode") || "analyze") === "comment" ? DEFAULT_FAIL_ON : raw;
}
function deepInput(ctx) {
  let v = input(ctx, "deep");
  if (v !== "" && v !== "true" && v !== "false")
    throw new ActionError("deep must be true or false");
  return v === "true";
}
async function check2(ctx, cwd, o) {
  let argv = ["check", "--format", "json", "--output", o.reportFile];
  if (o.base !== void 0)
    argv.push("--base", o.base);
  let failOn = failOnInput(ctx);
  if (failOn !== "")
    argv.push(`--fail-on=${failOn}`);
  if (deepInput(ctx))
    argv.push("--deep");
  let registry = input(ctx, "registry");
  if (registry !== "")
    argv.push("--registry", registry);
  let report, code = await main(argv, { stdout: ctx.stdout, stderr: ctx.stderr, cwd, env: ctx.env, isTTY: !1 }, {
    ...ctx.deps,
    onReport: (r) => {
      report = r;
    }
  });
  return report !== void 0 && code !== 2 ? { code, report } : { code };
}
async function reportOutputs(ctx, r) {
  await setOutput(ctx, "findings", r.findings.length), await setOutput(ctx, "high", r.findings.filter((f) => f.severity === "high").length);
}
async function analyze(ctx, cwd) {
  let reportFile = outFile(ctx, cwd, "report-path", "scriptkitty-report.json"), sarifFile = outFile(ctx, cwd, "sarif-path", "scriptkitty.sarif"), base = input(ctx, "base"), { code, report } = await check2(ctx, cwd, { reportFile, ...base !== "" ? { base } : {} });
  if (await setOutput(ctx, "exit-code", code), report === void 0)
    return 1;
  await reportOutputs(ctx, report), await writeFile3(sarifFile, renderSarif(report)).catch((e) => {
    throw new ActionError(`cannot write sarif-path: ${e.code ?? "error"}`);
  });
  let pinChanged = base !== "" ? await pinFileChanged(cwd, base) : !1;
  return await addSummary(ctx, renderMarkdown(report, { pinFileChanged: pinChanged })), code === 0 ? 0 : 1;
}
function verdictFor(ctx, code, r) {
  let raw = failOnInput(ctx), failOn = parseFailOn(raw === "" ? void 0 : raw), n = (k, what) => `${k} ${what}${k === 1 ? "" : "s"}`;
  if (code === 1)
    return { state: "failure", description: `${n(r.findings.filter((f) => failOn.has(f.kind)).length, "finding")} match fail-on (${raw})` };
  if (code === 3)
    return { state: "failure", description: "analysis incomplete while fail-on is set" };
  if (failOn.size === 0)
    return { state: "success", description: `report only (fail-on: ${raw === "" ? "not set" : raw}): ${n(r.findings.length, "finding")}` };
  return { state: "success", description: `no findings match fail-on (${raw})` };
}
var MAX_STATUS = 140, PIN_NOTE = "; scriptkitty.lock.json changed";
function statusDescription(main, pinChanged) {
  let tail = pinChanged ? PIN_NOTE : "", room = MAX_STATUS - tail.length, head = sanitizeText(main, Number.MAX_SAFE_INTEGER);
  return `${head.length > room ? `${head.slice(0, room - 3)}...` : head}${tail}`;
}
async function comment(ctx, cwd) {
  let token = input(ctx, "github-token");
  if (token === "")
    throw new ActionError("comment mode needs the github-token input");
  if (ctx.env.GITHUB_EVENT_NAME !== "workflow_run")
    throw new ActionError("comment mode runs on a workflow_run event (never pull_request_target)");
  let reportFile = outFile(ctx, cwd, "report-path", "scriptkitty-report.json"), repo = ctx.env.GITHUB_REPOSITORY ?? "", api = ctx.env.GITHUB_API_URL || "https://api.github.com", eventPath = ctx.env.GITHUB_EVENT_PATH;
  if (eventPath === void 0 || eventPath === "")
    throw new ActionError("GITHUB_EVENT_PATH is not set");
  let event = JSON.parse(await readFile3(eventPath, "utf8")), prInput = input(ctx, "pr-number");
  if (prInput !== "" && !/^[1-9][0-9]{0,9}$/.test(prInput))
    throw new ActionError("pr-number must be a pull request number");
  let opts = { api, repo, token, ...ctx.fetch !== void 0 ? { fetch: ctx.fetch } : {} }, res = await resolvePullRequest({ ...opts, event, ...prInput !== "" ? { prNumber: Number(prInput) } : {} });
  if (res.kind === "skip")
    return command(ctx, "notice", `scriptkitty: skipped, ${res.reason}`), 0;
  let runId = ctx.env.GITHUB_RUN_ID ?? "", server = ctx.env.GITHUB_SERVER_URL ?? "", targetUrl = /^[0-9]+$/.test(runId) && /^https:\/\/[^\s/]+$/.test(server) ? `${server}/${repo}/actions/runs/${runId}` : void 0, status = (v) => postCommitStatus({ ...opts, sha: res.headSha, ...v, ...targetUrl !== void 0 ? { targetUrl } : {} }), fail = async (msg, description) => (ctx.stderr(`error: ${sanitizeText(msg, 1000)}
`), await status({ state: "error", description }).catch((e) => apiError(ctx, e)), 1);
  if (res.kind === "too-many")
    return fail(`more than ${MAX_PULLS} open pull requests have head ${res.headSha}; scriptkitty checks at most ${MAX_PULLS}`, `more than ${MAX_PULLS} open pull requests share this head commit; scriptkitty checks at most ${MAX_PULLS}`);
  try {
    return await commentVerified(ctx, cwd, { ...opts, headSha: res.headSha, pulls: res.pulls, reportFile, status, fail });
  } catch (e) {
    throw await status({ state: "error", description: "scriptkitty failed; see the workflow run" }).catch(() => {
      return;
    }), e;
  }
}
var SEVERITY_ORDER = { error: 3, failure: 2, success: 1, pending: 0 };
function perBase(file, baseSha) {
  let ext = path9.extname(file);
  return `${file.slice(0, file.length - ext.length)}-${baseSha.slice(0, 12)}${ext}`;
}
async function commentVerified(ctx, cwd, o) {
  let head = await gitHeadSha(cwd);
  if (head !== o.headSha)
    return o.fail(`the checkout (${head ?? "no commit"}) is not the pull request head ${o.headSha}; check out github.event.workflow_run.head_sha`, "the checkout is not the pull request head; see the workflow run");
  let bases = /* @__PURE__ */ new Map;
  for (let p of o.pulls)
    if (!bases.has(p.baseSha))
      bases.set(p.baseSha, p.baseRef);
  let results = /* @__PURE__ */ new Map;
  for (let [baseSha, baseRef] of bases) {
    let reportFile = bases.size === 1 ? o.reportFile : perBase(o.reportFile, baseSha), { code, report } = await check2(ctx, cwd, { base: baseSha, reportFile });
    if (report === void 0) {
      ctx.stderr(`error: scriptkitty could not analyse the pull request against base ${sanitizeText(baseSha)}
`);
      let verdict = { state: "error", description: "scriptkitty could not analyse this pull request; see the workflow run" };
      results.set(baseSha, { baseSha, baseRef, code, verdict });
      continue;
    }
    let verdict = verdictFor(ctx, code, report), pinChanged = await pinFileChanged(cwd, baseSha), body = commentBody(report, { pinFileChanged: pinChanged, verdict, headSha: o.headSha, baseSha });
    await addSummary(ctx, body), results.set(baseSha, { baseSha, baseRef, code, verdict, report, body, pinChanged });
  }
  let worst;
  for (let r of results.values())
    if (worst === void 0 || SEVERITY_ORDER[r.verdict.state] > SEVERITY_ORDER[worst.verdict.state])
      worst = r;
  let decided = worst;
  if (await setOutput(ctx, "exit-code", decided.code), decided.report !== void 0)
    await reportOutputs(ctx, decided.report);
  let posted = decided.body !== void 0;
  for (let p of o.pulls) {
    let body = results.get(p.baseSha).body;
    if (body === void 0)
      continue;
    await upsertPrComment({ ...o, pr: p.number, body }).catch((e) => {
      posted = !1, apiError(ctx, e);
    });
  }
  let pinChanged = [...results.values()].some((r) => r.pinChanged === !0), description = statusDescription(bases.size > 1 ? `base ${sanitizeText(decided.baseRef || decided.baseSha.slice(0, 12), 40)}: ${decided.verdict.description}` : decided.verdict.description, pinChanged);
  return await o.status({ state: decided.verdict.state, description }).catch((e) => {
    posted = !1, apiError(ctx, e);
  }), posted && decided.code === 0 ? 0 : 1;
}
function apiError(ctx, e) {
  if (e instanceof GitHubApiError || e instanceof UsageError)
    ctx.stderr(`error: ${sanitizeText(e.message, 1000)}
`);
  else
    throw e;
}
async function runAction(ctx) {
  try {
    let mode = input(ctx, "mode") || "analyze";
    deepInput(ctx);
    let cwd = path9.resolve(ctx.env.GITHUB_WORKSPACE || process.cwd(), input(ctx, "working-directory") || ".");
    if (mode === "analyze")
      return await analyze(ctx, cwd);
    if (mode === "comment")
      return await comment(ctx, cwd);
    throw new ActionError("mode must be analyze or comment");
  } catch (e) {
    if (e instanceof ActionError || e instanceof UsageError || e instanceof GitHubApiError)
      ctx.stderr(`error: ${sanitizeText(e.message, 1000)}
`);
    else if (e instanceof SyntaxError)
      ctx.stderr(`error: the event payload is not valid JSON
`);
    else if (ctx.stderr(`internal error
`), ctx.env.SCRIPTKITTY_DEBUG === "1")
      ctx.stderr(`${sanitizeText(e instanceof Error ? e.stack ?? e.message : String(e), 4000)}
`);
    return 1;
  }
}
var entry = process.argv[1];
if (entry !== void 0 && path9.resolve(entry) === fileURLToPath(import.meta.url)) {
  let env = { ...process.env };
  delete process.env["INPUT_GITHUB-TOKEN"], runAction({
    env,
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s)
  }).then((code) => {
    process.exitCode = code;
  });
}
export {
  runAction
};

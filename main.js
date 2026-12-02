"use strict";
var ConfigStudioTraefikPlugin = (() => {
  var __defProp = Object.defineProperty;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

  // src/linter.ts
  function lintTraefikIndex(index) {
    const issues = [];
    index.routers.forEach((router) => {
      if (!router.rule) {
        issues.push({
          severity: "error",
          code: "MISSING_RULE",
          message: `Router '${router.id}' has no routing rule defined.`,
          file: router.file,
          line: router.line
        });
      }
      if (router.service) {
        const cleanSvc = router.service.replace(/@file$/, "").trim();
        const hasSvc = index.services.has(cleanSvc) || index.services.has(`${cleanSvc}-svc`) || index.services.has(`${cleanSvc}-service`) || cleanSvc.endsWith("-svc") && index.services.has(cleanSvc.replace(/-svc$/, "")) || cleanSvc.endsWith("-service") && index.services.has(cleanSvc.replace(/-service$/, ""));
        if (!hasSvc) {
          issues.push({
            severity: "error",
            code: "UNRESOLVED_SERVICE",
            message: `Router '${router.id}' references service '${router.service}', but it is not defined in any file.`,
            file: router.file,
            line: router.serviceLine || router.line
          });
        }
      }
      router.middlewares.forEach((mw) => {
        const cleanMw = mw.replace(/@file$/, "").trim();
        const hasMw = index.middlewares.has(cleanMw) || index.middlewares.has(`mw-${cleanMw}`) || cleanMw.startsWith("mw-") && index.middlewares.has(cleanMw.substring(3));
        if (!hasMw) {
          issues.push({
            severity: "error",
            code: "UNRESOLVED_MIDDLEWARE",
            message: `Middleware '${mw}' referenced in router '${router.id}' is not defined in any scanned file.`,
            file: router.file,
            line: router.middlewareLines?.[mw] || router.line
          });
        }
      });
    });
    const hostEntryPointMap = /* @__PURE__ */ new Map();
    index.routers.forEach((router) => {
      if (!router.host) return;
      const entryPoints = router.entryPoints.length > 0 ? router.entryPoints : ["default"];
      entryPoints.forEach((ep) => {
        const key = `${router.host.toLowerCase()}::${ep.toLowerCase()}`;
        const list = hostEntryPointMap.get(key) || [];
        list.push({
          routerId: router.id,
          file: router.file,
          line: router.line,
          priority: router.priority
        });
        hostEntryPointMap.set(key, list);
      });
    });
    hostEntryPointMap.forEach((routers, key) => {
      if (routers.length > 1) {
        const priorities = routers.map((r) => r.priority ?? 0);
        const allSamePriority = priorities.every((p) => p === priorities[0]);
        if (allSamePriority) {
          const [host, ep] = key.split("::");
          routers.forEach((r, idx) => {
            const other = routers[(idx + 1) % routers.length];
            issues.push({
              severity: "warning",
              code: "DUPLICATE_HOST",
              message: `Conflicting Host('${host}') on entryPoint '${ep}' between router '${r.routerId}' and '${other.routerId}' without priority.`,
              file: r.file,
              line: r.line,
              relatedFile: other.file,
              relatedLine: other.line
            });
          });
        }
      }
    });
    return issues;
  }

  // src/parser.ts
  function parseTraefikYaml(yamlContent, filePath) {
    const middlewares = [];
    const routers = [];
    const services = [];
    const sectionLines = {};
    const lines = yamlContent.split(/\r?\n/);
    let currentSection = null;
    let currentItem = null;
    let currentProperty = null;
    let sectionIndent = -1;
    let itemIndent = -1;
    function finalizeCurrentItem() {
      if (!currentItem) return;
      if (currentSection === "routers") {
        const router = {
          id: currentItem.id,
          file: filePath,
          line: currentItem.line,
          rule: currentItem.rule || "",
          host: extractHostFromRule(currentItem.rule || ""),
          entryPoints: currentItem.entryPoints || [],
          service: currentItem.service || currentItem.id,
          serviceLine: currentItem.serviceLine,
          middlewares: currentItem.middlewares || [],
          middlewareLines: currentItem.middlewareLines || {},
          tls: Boolean(currentItem.tls),
          certResolver: currentItem.certResolver,
          priority: currentItem.priority
        };
        routers.push(router);
      } else if (currentSection === "services") {
        const service = {
          id: currentItem.id,
          file: filePath,
          line: currentItem.line,
          type: currentItem.type || "loadBalancer",
          servers: currentItem.servers || [],
          passHostHeader: currentItem.passHostHeader
        };
        services.push(service);
      } else if (currentSection === "middlewares") {
        const middleware = {
          id: currentItem.id,
          name: currentItem.id,
          file: filePath,
          line: currentItem.line,
          type: currentItem.type || "custom",
          summary: currentItem.summary || buildMiddlewareSummary(currentItem.type, currentItem.raw),
          rawConfig: currentItem.raw
        };
        middlewares.push(middleware);
      }
      currentItem = null;
      currentProperty = null;
    }
    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const lineNumber = i + 1;
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        continue;
      }
      const indent = rawLine.search(/\S/);
      const isSectionHeaderCandidate = trimmed === "routers:" || trimmed === "services:" || trimmed === "middlewares:" || trimmed.match(/^(routers|services|middlewares)\s*:\s*$/);
      if (isSectionHeaderCandidate && (itemIndent === -1 || indent < itemIndent)) {
        finalizeCurrentItem();
        const match = trimmed.match(/^(routers|services|middlewares)/);
        currentSection = match ? match[1] : null;
        if (currentSection) {
          sectionLines[currentSection] = lineNumber;
        }
        sectionIndent = indent;
        itemIndent = -1;
        continue;
      }
      if (currentSection && sectionIndent !== -1 && indent <= sectionIndent && trimmed.endsWith(":") && !trimmed.startsWith("-")) {
        finalizeCurrentItem();
        currentSection = null;
        sectionIndent = -1;
        itemIndent = -1;
        continue;
      }
      if (!currentSection) continue;
      const isItemHeaderCandidate = trimmed.match(/^([a-zA-Z0-9_\-\.]+)\s*:\s*$/);
      if (isItemHeaderCandidate && indent > sectionIndent && (itemIndent === -1 || indent <= itemIndent)) {
        finalizeCurrentItem();
        itemIndent = indent;
        currentItem = {
          id: isItemHeaderCandidate[1],
          line: lineNumber
        };
        currentProperty = null;
        continue;
      }
      if (!currentItem) continue;
      if (indent > itemIndent) {
        const propMatch = trimmed.match(/^([a-zA-Z0-9_\-]+)\s*:\s*(.*)$/);
        if (propMatch && !trimmed.startsWith("-")) {
          const key = propMatch[1];
          const val = propMatch[2].trim();
          currentProperty = key;
          if (currentSection === "routers") {
            if (key === "rule") {
              currentItem.rule = cleanQuote(val);
            } else if (key === "service") {
              currentItem.service = cleanQuote(val);
              currentItem.serviceLine = lineNumber;
            } else if (key === "priority") {
              currentItem.priority = parseInt(val, 10);
            } else if (key === "tls") {
              currentItem.tls = true;
              if (val && val !== "{}") {
                const crMatch = val.match(/certResolver\s*:\s*['"]?([a-zA-Z0-9_\-]+)['"]?/);
                if (crMatch) currentItem.certResolver = crMatch[1];
              }
            } else if (key === "certResolver") {
              currentItem.tls = true;
              currentItem.certResolver = cleanQuote(val);
            } else if (key === "middlewares") {
              currentItem.middlewares = currentItem.middlewares || [];
              currentItem.middlewareLines = currentItem.middlewareLines || {};
              if (val.startsWith("[") && val.endsWith("]")) {
                const items = parseInlineArray(val);
                items.forEach((item) => {
                  currentItem.middlewares.push(item);
                  currentItem.middlewareLines[item] = lineNumber;
                });
              }
            } else if (key === "entryPoints") {
              currentItem.entryPoints = currentItem.entryPoints || [];
              if (val.startsWith("[") && val.endsWith("]")) {
                currentItem.entryPoints.push(...parseInlineArray(val));
              }
            }
          } else if (currentSection === "services") {
            if (key === "passHostHeader") {
              currentItem.passHostHeader = val.toLowerCase() === "true";
            } else if (key === "loadBalancer" || key === "weighted" || key === "mirroring") {
              currentItem.type = key;
            }
          } else if (currentSection === "middlewares") {
            if (!currentItem.type) {
              currentItem.type = key;
              currentItem.raw = currentItem.raw || {};
              if (val) currentItem.raw[key] = val;
            }
          }
          continue;
        }
        const listMatch = trimmed.match(/^-\s*(.*)$/);
        if (listMatch) {
          const val = cleanQuote(listMatch[1].trim());
          if (currentSection === "routers") {
            if (currentProperty === "middlewares") {
              currentItem.middlewares = currentItem.middlewares || [];
              currentItem.middlewareLines = currentItem.middlewareLines || {};
              currentItem.middlewares.push(val);
              currentItem.middlewareLines[val] = lineNumber;
            } else if (currentProperty === "entryPoints") {
              currentItem.entryPoints = currentItem.entryPoints || [];
              currentItem.entryPoints.push(val);
            }
          } else if (currentSection === "services") {
            const urlMatch = val.match(/^url\s*:\s*['"]?([^'"]+)['"]?/);
            if (urlMatch) {
              currentItem.servers = currentItem.servers || [];
              currentItem.servers.push(urlMatch[1]);
            } else if (val.startsWith("http://") || val.startsWith("https://")) {
              currentItem.servers = currentItem.servers || [];
              currentItem.servers.push(val);
            }
          } else if (currentSection === "middlewares") {
            currentItem.raw = currentItem.raw || {};
            if (currentProperty) {
              currentItem.raw[currentProperty] = currentItem.raw[currentProperty] || [];
              if (Array.isArray(currentItem.raw[currentProperty])) {
                currentItem.raw[currentProperty].push(val);
              }
            }
          }
          continue;
        }
        if (currentSection === "routers" && (currentProperty === "tls" || trimmed.startsWith("certResolver:"))) {
          const crSubMatch = trimmed.match(/^certResolver\s*:\s*['"]?([a-zA-Z0-9_\-]+)['"]?/);
          if (crSubMatch) {
            currentItem.tls = true;
            currentItem.certResolver = crSubMatch[1];
          }
        } else if (currentSection === "services" && trimmed.startsWith("url:")) {
          const uMatch = trimmed.match(/^url\s*:\s*['"]?([^'"]+)['"]?/);
          if (uMatch) {
            currentItem.servers = currentItem.servers || [];
            currentItem.servers.push(uMatch[1]);
          }
        }
      }
    }
    finalizeCurrentItem();
    return { middlewares, routers, services, sectionLines };
  }
  function cleanQuote(str) {
    if (!str) return "";
    str = str.trim();
    if (str.startsWith('"') && str.endsWith('"') || str.startsWith("'") && str.endsWith("'")) {
      return str.slice(1, -1);
    }
    return str;
  }
  function parseInlineArray(str) {
    const content = str.slice(1, -1).trim();
    if (!content) return [];
    return content.split(",").map((s) => cleanQuote(s.trim())).filter(Boolean);
  }
  function extractHostFromRule(rule) {
    if (!rule) return void 0;
    const hostMatch = rule.match(/Host\s*\(\s*[`'"]([^`'"]+)[`'"]\s*\)/i);
    if (hostMatch) {
      return hostMatch[1];
    }
    const regexpMatch = rule.match(/HostRegexp\s*\(\s*[`'"]([^`'"]+)[`'"]\s*\)/i);
    if (regexpMatch) {
      return regexpMatch[1];
    }
    return void 0;
  }
  function buildMiddlewareSummary(type, raw) {
    if (!type) return "Custom Middleware";
    switch (type) {
      case "ipAllowList": {
        const ranges = raw?.sourceRange;
        const count = Array.isArray(ranges) ? ranges.length : 1;
        return `ipAllowList (${count} CIDR${count > 1 ? "s" : ""})`;
      }
      case "basicAuth":
        return "basicAuth (Protected)";
      case "headers":
        return "Security Headers";
      case "rateLimit":
        return "Rate Limiting";
      case "compress":
        return "Gzip/Brotli Compression";
      case "stripPrefix":
        return "Prefix Stripper";
      case "redirectRegex":
      case "redirectScheme":
        return "Redirect Rule";
      case "forwardAuth":
        return "Forward Authentication";
      case "plugin":
        return "Custom Traefik Plugin";
      default:
        return `${type} Middleware`;
    }
  }

  // src/indexer.ts
  var TraefikWorkspaceIndexer = class {
    constructor(fs) {
      __publicField(this, "fs");
      __publicField(this, "currentIndex", null);
      __publicField(this, "isScanning", false);
      this.fs = fs;
    }
    getIndex() {
      return this.currentIndex;
    }
    async scanWorkspace() {
      if (this.isScanning) {
        return this.currentIndex || {
          middlewares: /* @__PURE__ */ new Map(),
          services: /* @__PURE__ */ new Map(),
          routers: /* @__PURE__ */ new Map(),
          files: [],
          issues: [],
          lastScanTime: Date.now()
        };
      }
      this.isScanning = true;
      try {
        const allFiles = await this.fs.listFiles();
        const traefikFiles = allFiles.filter((f) => {
          const lower = f.toLowerCase();
          if (!lower.endsWith(".yml") && !lower.endsWith(".yaml")) return false;
          const name = lower.split(/[\\/]/).pop() || "";
          return name.startsWith("mw-") || name.startsWith("ser-") || name.startsWith("traefik") || name === "config.yml" || name === "config.yaml" || lower.startsWith("rules/") || lower.startsWith("rules\\") || lower.includes("/rules/") || lower.includes("\\rules\\") || lower.startsWith("conf.d/") || lower.startsWith("conf.d\\") || lower.includes("/conf.d/") || lower.includes("\\conf.d\\");
        });
        const middlewares = /* @__PURE__ */ new Map();
        const services = /* @__PURE__ */ new Map();
        const routers = /* @__PURE__ */ new Map();
        let detectedRulesDir;
        for (const f of allFiles) {
          const lower = f.toLowerCase();
          if (lower.startsWith("rules/") || lower.startsWith("rules\\") || lower === "rules") {
            detectedRulesDir = "rules";
            break;
          }
          if (lower.includes("/rules/") || lower.includes("\\rules\\")) {
            const idx = lower.lastIndexOf("rules");
            detectedRulesDir = f.substring(0, idx + 5);
            break;
          }
        }
        if (!detectedRulesDir) {
          for (const f of allFiles) {
            const lower = f.toLowerCase();
            if (lower.startsWith("conf.d/") || lower.startsWith("conf.d\\")) {
              detectedRulesDir = "conf.d";
              break;
            }
          }
        }
        if (!detectedRulesDir) {
          detectedRulesDir = "rules";
        }
        const validTraefikFiles = [];
        let batchFiles = {};
        if (this.fs.batchRead && traefikFiles.length > 0) {
          try {
            batchFiles = await this.fs.batchRead({ paths: traefikFiles }) || {};
          } catch (err) {
            console.warn("[TraefikIndexer] Batch read failed, falling back to sequential read:", err);
            batchFiles = {};
          }
        }
        for (const filePath of traefikFiles) {
          try {
            let content = batchFiles[filePath] ?? batchFiles[filePath.replace(/\\/g, "/")];
            if (content === void 0) {
              content = await this.fs.readFile(filePath);
            }
            if (!content) continue;
            const parsed = parseTraefikYaml(content, filePath);
            const hasEntities = parsed.middlewares.length > 0 || parsed.services.length > 0 || parsed.routers.length > 0;
            const lower = filePath.toLowerCase();
            const inRulesFolder = lower.startsWith("rules/") || lower.startsWith("rules\\") || lower.includes("/rules/") || lower.includes("\\rules\\") || lower.startsWith("conf.d/") || lower.startsWith("conf.d\\") || lower.includes("/conf.d/") || lower.includes("\\conf.d\\");
            if (hasEntities || inRulesFolder) {
              validTraefikFiles.push(filePath);
            }
            parsed.middlewares.forEach((m) => {
              middlewares.set(m.id, m);
            });
            parsed.services.forEach((s) => {
              services.set(s.id, s);
            });
            parsed.routers.forEach((r) => {
              routers.set(r.id, r);
            });
          } catch (err) {
            console.warn(`[TraefikIndexer] Failed to parse ${filePath}:`, err);
          }
        }
        const index = {
          middlewares,
          services,
          routers,
          files: validTraefikFiles,
          rulesDir: detectedRulesDir,
          issues: [],
          lastScanTime: Date.now()
        };
        index.issues = lintTraefikIndex(index);
        this.currentIndex = index;
        return index;
      } finally {
        this.isScanning = false;
      }
    }
    findDefinition(reference) {
      if (!this.currentIndex || !reference) return null;
      const cleanRef = reference.replace(/@file$/, "").trim();
      if (this.currentIndex.middlewares.has(cleanRef)) {
        const mw = this.currentIndex.middlewares.get(cleanRef);
        return { file: mw.file, line: mw.line, type: "middleware" };
      }
      if (this.currentIndex.middlewares.has(`mw-${cleanRef}`)) {
        const mw = this.currentIndex.middlewares.get(`mw-${cleanRef}`);
        return { file: mw.file, line: mw.line, type: "middleware" };
      }
      if (cleanRef.startsWith("mw-") && this.currentIndex.middlewares.has(cleanRef.substring(3))) {
        const mw = this.currentIndex.middlewares.get(cleanRef.substring(3));
        return { file: mw.file, line: mw.line, type: "middleware" };
      }
      if (this.currentIndex.services.has(cleanRef)) {
        const svc = this.currentIndex.services.get(cleanRef);
        return { file: svc.file, line: svc.line, type: "service" };
      }
      if (this.currentIndex.services.has(`${cleanRef}-svc`)) {
        const svc = this.currentIndex.services.get(`${cleanRef}-svc`);
        return { file: svc.file, line: svc.line, type: "service" };
      }
      if (this.currentIndex.services.has(`${cleanRef}-service`)) {
        const svc = this.currentIndex.services.get(`${cleanRef}-service`);
        return { file: svc.file, line: svc.line, type: "service" };
      }
      if (cleanRef.endsWith("-svc") && this.currentIndex.services.has(cleanRef.replace(/-svc$/, ""))) {
        const svc = this.currentIndex.services.get(cleanRef.replace(/-svc$/, ""));
        return { file: svc.file, line: svc.line, type: "service" };
      }
      if (cleanRef.endsWith("-service") && this.currentIndex.services.has(cleanRef.replace(/-service$/, ""))) {
        const svc = this.currentIndex.services.get(cleanRef.replace(/-service$/, ""));
        return { file: svc.file, line: svc.line, type: "service" };
      }
      return null;
    }
  };

  // src/monacoProvider.ts
  function getYamlContext(lines, lineNumber, column) {
    const lineIdx = lineNumber - 1;
    const currentLine = lines[lineIdx] || "";
    const textUntilPos = currentLine.substring(0, column - 1);
    const trimmedUntil = textUntilPos.trim();
    if (textUntilPos.includes("service:")) {
      return { contextType: "service", isListItem: false, prefix: textUntilPos.split("service:")[1] || "" };
    }
    if (textUntilPos.includes("certResolver:")) {
      return { contextType: "certResolver", isListItem: false, prefix: textUntilPos.split("certResolver:")[1] || "" };
    }
    const isListItem = /^\s*-\s*/.test(textUntilPos) || /^\s*-\S*/.test(textUntilPos);
    if (isListItem) {
      const currentIndent = textUntilPos.search(/-/);
      for (let i = lineIdx - 1; i >= 0 && i >= lineIdx - 30; i--) {
        const prevLine = lines[i];
        if (!prevLine || !prevLine.trim() || prevLine.trim().startsWith("#")) continue;
        const prevIndent = prevLine.search(/\S/);
        if (prevIndent < currentIndent) {
          const trimmedPrev = prevLine.trim();
          if (trimmedPrev.startsWith("middlewares:")) {
            return { contextType: "middlewares", isListItem: true, prefix: textUntilPos.replace(/^\s*-[\s"']*/, "") };
          }
          if (trimmedPrev.startsWith("entryPoints:")) {
            return { contextType: "entryPoints", isListItem: true, prefix: textUntilPos.replace(/^\s*-[\s"']*/, "") };
          }
          break;
        }
      }
      if (textUntilPos.includes("@") || textUntilPos.includes("mw-")) {
        return { contextType: "middlewares", isListItem: true, prefix: textUntilPos.replace(/^\s*-[\s"']*/, "") };
      }
    }
    if (trimmedUntil === "" || trimmedUntil === "http:" || trimmedUntil === "routers:") {
      return { contextType: "snippet", isListItem: false, prefix: "" };
    }
    return { contextType: "unknown", isListItem: false, prefix: "" };
  }
  function extractTokenAtPosition(lineContent, column) {
    if (!lineContent) return null;
    const colIdx = Math.max(0, Math.min(column - 1, lineContent.length - 1));
    let quoteStart = -1;
    let quoteEnd = -1;
    let quoteChar = "";
    for (let i = colIdx; i >= 0; i--) {
      if (lineContent[i] === '"' || lineContent[i] === "'") {
        quoteStart = i;
        quoteChar = lineContent[i];
        break;
      }
    }
    if (quoteStart !== -1) {
      for (let i = colIdx; i < lineContent.length; i++) {
        if (lineContent[i] === quoteChar && i !== quoteStart) {
          quoteEnd = i;
          break;
        }
      }
      if (quoteEnd === -1 && colIdx === quoteStart) {
        for (let i = quoteStart + 1; i < lineContent.length; i++) {
          if (lineContent[i] === quoteChar) {
            quoteEnd = i;
            break;
          }
        }
      }
    }
    if (quoteStart !== -1 && quoteEnd !== -1 && quoteStart < quoteEnd) {
      const rawToken2 = lineContent.substring(quoteStart + 1, quoteEnd).trim();
      if (rawToken2) {
        const cleanRef2 = rawToken2.replace(/@file$/, "").trim();
        return {
          rawToken: rawToken2,
          cleanRef: cleanRef2,
          startCol: quoteStart + 2,
          // 1-based start inside quote
          endCol: quoteEnd + 1
          // 1-based end inside quote
        };
      }
    }
    const isTokenChar = (c) => /[a-zA-Z0-9_\-\.\@]/.test(c);
    let targetIdx = colIdx;
    if (!isTokenChar(lineContent[targetIdx]) && targetIdx > 0 && isTokenChar(lineContent[targetIdx - 1])) {
      targetIdx = targetIdx - 1;
    }
    if (!isTokenChar(lineContent[targetIdx])) {
      return null;
    }
    let start = targetIdx;
    while (start > 0 && isTokenChar(lineContent[start - 1])) {
      start--;
    }
    let end = targetIdx;
    while (end < lineContent.length - 1 && isTokenChar(lineContent[end + 1])) {
      end++;
    }
    let rawToken = lineContent.substring(start, end + 1);
    if (rawToken.startsWith("-") && rawToken.length > 1) {
      rawToken = rawToken.substring(1);
      start++;
    }
    rawToken = rawToken.trim();
    if (!rawToken || rawToken === "-") return null;
    const cleanRef = rawToken.replace(/@file$/, "").trim();
    return {
      rawToken,
      cleanRef,
      startCol: start + 1,
      endCol: end + 2
    };
  }
  function computeCompletionRangeAndText(lineContent, column, value, kind) {
    const textUntilPos = lineContent.substring(0, column - 1);
    if (kind === "list") {
      const dashMatch = textUntilPos.match(/^(\s*-)(.*)$/);
      if (dashMatch) {
        const dashPart = dashMatch[1];
        const afterDash = dashMatch[2];
        const dashCol = dashPart.length;
        if (afterDash === "") {
          return {
            startCol: dashCol,
            endCol: column,
            insertText: `- ${value}`
          };
        }
        const spaceMatch = afterDash.match(/^(\s+)(.*)$/);
        if (spaceMatch) {
          const spaces = spaceMatch[1];
          const startWordCol = dashCol + spaces.length + 1;
          return {
            startCol: startWordCol,
            endCol: column,
            insertText: value
          };
        } else {
          return {
            startCol: dashCol,
            endCol: column,
            insertText: `- ${value}`
          };
        }
      }
      return {
        startCol: column,
        endCol: column,
        insertText: value
      };
    } else {
      const colonIdx = textUntilPos.lastIndexOf(":");
      if (colonIdx !== -1) {
        const colonCol = colonIdx + 1;
        const afterColon = textUntilPos.substring(colonIdx + 1);
        if (afterColon === "") {
          return {
            startCol: colonCol,
            endCol: column,
            insertText: `: ${value}`
          };
        }
        const spaceMatch = afterColon.match(/^(\s+)(.*)$/);
        if (spaceMatch) {
          const startValCol = colonCol + spaceMatch[1].length + 1;
          return {
            startCol: startValCol,
            endCol: column,
            insertText: value
          };
        } else {
          return {
            startCol: colonCol,
            endCol: column,
            insertText: `: ${value}`
          };
        }
      }
      return {
        startCol: column,
        endCol: column,
        insertText: value
      };
    }
  }
  function getTraefikSuggestions(lineContent, lineNumber, column, lines, index) {
    const suggestions = [];
    const ctx = getYamlContext(lines, lineNumber, column);
    if (ctx.contextType === "middlewares" && index) {
      index.middlewares.forEach((mw) => {
        const bareRange = computeCompletionRangeAndText(lineContent, column, mw.id, "list");
        suggestions.push({
          label: mw.id,
          kind: 18,
          // Reference
          insertText: bareRange.insertText,
          range: {
            startLineNumber: lineNumber,
            startColumn: bareRange.startCol,
            endLineNumber: lineNumber,
            endColumn: bareRange.endCol
          },
          detail: `Traefik Middleware (${mw.type})`,
          sortText: `0_${mw.id}`,
          documentation: {
            value: `**${mw.id}** (${mw.summary || mw.type})

Defined in [${mw.file}:${mw.line}](file://${mw.file}#L${mw.line})`
          }
        });
        const withFile = `${mw.id}@file`;
        const fileRange = computeCompletionRangeAndText(lineContent, column, withFile, "list");
        suggestions.push({
          label: withFile,
          kind: 18,
          // Reference
          insertText: fileRange.insertText,
          range: {
            startLineNumber: lineNumber,
            startColumn: fileRange.startCol,
            endLineNumber: lineNumber,
            endColumn: fileRange.endCol
          },
          detail: `Traefik Middleware (${mw.type}) \u2014 @file`,
          sortText: `1_${mw.id}`,
          documentation: {
            value: `**${withFile}** (${mw.summary || mw.type})

Defined in [${mw.file}:${mw.line}](file://${mw.file}#L${mw.line})`
          }
        });
      });
    }
    if (ctx.contextType === "service" && index) {
      index.services.forEach((svc) => {
        const svcRange = computeCompletionRangeAndText(lineContent, column, svc.id, "kv");
        suggestions.push({
          label: svc.id,
          kind: 7,
          // Class
          insertText: svcRange.insertText,
          range: {
            startLineNumber: lineNumber,
            startColumn: svcRange.startCol,
            endLineNumber: lineNumber,
            endColumn: svcRange.endCol
          },
          detail: `Traefik Service (${svc.type})`,
          sortText: `0_${svc.id}`,
          documentation: {
            value: `Target servers: ${svc.servers.join(", ") || "None"}

Defined in [${svc.file}:${svc.line}](file://${svc.file}#L${svc.line})`
          }
        });
      });
    }
    if (ctx.contextType === "entryPoints") {
      const defaultEps = ["websecure", "web", "traefik"];
      defaultEps.forEach((ep, idx) => {
        const epRange = computeCompletionRangeAndText(lineContent, column, ep, "list");
        suggestions.push({
          label: ep,
          kind: 12,
          // Value
          insertText: epRange.insertText,
          range: {
            startLineNumber: lineNumber,
            startColumn: epRange.startCol,
            endLineNumber: lineNumber,
            endColumn: epRange.endCol
          },
          detail: ep === "websecure" ? "HTTPS (Port 443)" : ep === "web" ? "HTTP (Port 80)" : "Internal Dashboard (8080)",
          sortText: `0_${idx}_${ep}`
        });
      });
    }
    if (ctx.contextType === "certResolver") {
      const defaultResolvers = ["cloudflare-resolver", "letsencrypt", "le-http", "le-dns"];
      defaultResolvers.forEach((cr, idx) => {
        const crRange = computeCompletionRangeAndText(lineContent, column, cr, "kv");
        suggestions.push({
          label: cr,
          kind: 12,
          // Value
          insertText: crRange.insertText,
          range: {
            startLineNumber: lineNumber,
            startColumn: crRange.startCol,
            endLineNumber: lineNumber,
            endColumn: crRange.endCol
          },
          detail: `CertResolver (${cr})`,
          sortText: `0_${idx}_${cr}`
        });
      });
    }
    if (ctx.contextType === "snippet") {
      suggestions.push({
        label: "traefik-router-service",
        kind: 15,
        // Snippet
        insertText: [
          "http:",
          "  routers:",
          "    ${1:app}-router:",
          '      rule: "Host(`${2:app.example.com}`)"',
          "      entryPoints:",
          "        - websecure",
          "      middlewares:",
          "        - ${3:local-only}",
          "      service: ${1:app}-service",
          "      tls:",
          "        certResolver: ${4:cloudflare-resolver}",
          "",
          "  services:",
          "    ${1:app}-service:",
          "      loadBalancer:",
          "        servers:",
          '          - url: "http://${5:127.0.0.1:8080}"',
          "        passHostHeader: true"
        ].join("\n"),
        insertTextRules: 4,
        // InsertAsSnippet
        detail: "Traefik Router + Service LoadBalancer (Clean YAML format)"
      });
      suggestions.push({
        label: "traefik-middleware-ipAllowList",
        kind: 15,
        // Snippet
        insertText: [
          "http:",
          "  middlewares:",
          "    ${1:local-only}:",
          "      ipAllowList:",
          "        sourceRange:",
          '          - "127.0.0.1/32"',
          '          - "${2:192.168.1.0/24}"'
        ].join("\n"),
        insertTextRules: 4,
        // InsertAsSnippet
        detail: "Traefik IP AllowList Middleware snippet"
      });
    }
    return suggestions;
  }
  function setupMonacoTraefik(monaco, indexer) {
    if (!monaco || !monaco.languages) return;
    monaco.languages.registerCompletionItemProvider("yaml", {
      triggerCharacters: ["-", "@", ":", " "],
      provideCompletionItems: (model, position) => {
        const lineContent = model.getLineContent(position.lineNumber);
        const lines = model.getLinesContent ? model.getLinesContent() : model.getValue().split(/\r?\n/);
        const index = indexer.getIndex();
        const suggestions = getTraefikSuggestions(lineContent, position.lineNumber, position.column, lines, index);
        return { suggestions };
      }
    });
    monaco.languages.registerDefinitionProvider("yaml", {
      provideDefinition: (model, position) => {
        const lineContent = model.getLineContent(position.lineNumber);
        const token = extractTokenAtPosition(lineContent, position.column);
        if (!token) return null;
        const def = indexer.findDefinition(token.cleanRef) || indexer.findDefinition(token.rawToken);
        if (!def) return null;
        return {
          uri: model.uri,
          range: {
            startLineNumber: def.line,
            startColumn: 1,
            endLineNumber: def.line,
            endColumn: 100
          }
        };
      }
    });
    monaco.languages.registerHoverProvider?.("yaml", {
      provideHover: (model, position) => {
        const lineContent = model.getLineContent(position.lineNumber);
        const token = extractTokenAtPosition(lineContent, position.column);
        if (!token) return null;
        const index = indexer.getIndex();
        if (!index) return null;
        const def = indexer.findDefinition(token.cleanRef) || indexer.findDefinition(token.rawToken);
        if (!def) return null;
        let mdText = "";
        if (def.type === "middleware") {
          const mw = index.middlewares.get(token.cleanRef) || index.middlewares.get(`mw-${token.cleanRef}`);
          mdText = `**Traefik Middleware**: \`${mw?.id || token.cleanRef}\`

- **Type**: \`${mw?.type || "unknown"}\`
- **Summary**: ${mw?.summary || "N/A"}
- **Defined in**: [${def.file}:${def.line}](file://${def.file}#L${def.line})

*(\u0414\u0432\u043E\u0439\u043D\u043E\u0439 \u043A\u043B\u0438\u043A, \u041F\u041A\u041C \u0438\u043B\u0438 Ctrl+\u041A\u043B\u0438\u043A \u0434\u043B\u044F \u043F\u0435\u0440\u0435\u0445\u043E\u0434\u0430)*`;
        } else if (def.type === "service") {
          const svc = index.services.get(token.cleanRef);
          mdText = `**Traefik Service**: \`${svc?.id || token.cleanRef}\`

- **Type**: \`${svc?.type || "loadBalancer"}\`
- **Servers**: ${svc?.servers.join(", ") || "N/A"}
- **Defined in**: [${def.file}:${def.line}](file://${def.file}#L${def.line})

*(\u0414\u0432\u043E\u0439\u043D\u043E\u0439 \u043A\u043B\u0438\u043A, \u041F\u041A\u041C \u0438\u043B\u0438 Ctrl+\u041A\u043B\u0438\u043A \u0434\u043B\u044F \u043F\u0435\u0440\u0435\u0445\u043E\u0434\u0430)*`;
        }
        return {
          contents: [{ value: mdText }]
        };
      }
    });
    monaco.languages.registerLinkProvider?.("yaml", {
      provideLinks: (model) => {
        const index = indexer.getIndex();
        if (!index) return { links: [] };
        const links = [];
        const lineCount = model.getLineCount();
        for (let i = 1; i <= lineCount; i++) {
          const line = model.getLineContent(i);
          if (!line.trim() || line.trim().startsWith("#")) continue;
          index.middlewares.forEach((mw) => {
            const searchTokens = [mw.id, `${mw.id}@file`];
            for (const s of searchTokens) {
              const idx = line.indexOf(s);
              if (idx !== -1) {
                links.push({
                  range: {
                    startLineNumber: i,
                    startColumn: idx + 1,
                    endLineNumber: i,
                    endColumn: idx + 1 + s.length
                  },
                  tooltip: `Ctrl+Click: \u041F\u0435\u0440\u0435\u0439\u0442\u0438 \u043A \u043E\u043F\u0440\u0435\u0434\u0435\u043B\u0435\u043D\u0438\u044E ${mw.id} (${mw.file}:${mw.line})`
                });
                break;
              }
            }
          });
          index.services.forEach((svc) => {
            const idx = line.indexOf(svc.id);
            if (idx !== -1 && (line.includes("service:") || line.includes("service :"))) {
              links.push({
                range: {
                  startLineNumber: i,
                  startColumn: idx + 1,
                  endLineNumber: i,
                  endColumn: idx + 1 + svc.id.length
                },
                tooltip: `Ctrl+Click: \u041F\u0435\u0440\u0435\u0439\u0442\u0438 \u043A \u043E\u043F\u0440\u0435\u0434\u0435\u043B\u0435\u043D\u0438\u044E ${svc.id} (${svc.file}:${svc.line})`
              });
            }
          });
        }
        return { links };
      }
    });
  }

  // src/outlineProvider.ts
  function createTraefikOutlineProvider() {
    return {
      language: "yaml",
      parse: (content, filename) => {
        const lower = (filename || "").toLowerCase().replace(/\\/g, "/");
        const baseName = lower.split("/").pop() || "";
        const isTraefikCandidate = lower.includes("traefik") || lower.includes("/rules/") || lower.startsWith("rules/") || baseName.startsWith("mw-") || baseName.startsWith("ser-") || content.includes("routers:") || content.includes("middlewares:") || content.includes("http:") && (content.includes("services:") || content.includes("middlewares:"));
        if (!isTraefikCandidate) {
          return [];
        }
        const parsed = parseTraefikYaml(content, filename);
        if (parsed.routers.length === 0 && parsed.services.length === 0 && parsed.middlewares.length === 0) {
          return [];
        }
        const rootNodes = [];
        if (parsed.routers.length > 0) {
          const title = `\u{1F310} \u041C\u0430\u0440\u0448\u0440\u0443\u0442\u0438\u0437\u0430\u0442\u043E\u0440\u044B (${parsed.routers.length})`;
          const line = parsed.sectionLines?.routers || (parsed.routers[0].line > 1 ? parsed.routers[0].line - 1 : 1);
          rootNodes.push({
            id: "section_routers",
            label: title,
            name: title,
            type: "section",
            kind: "section",
            line,
            children: parsed.routers.map((r) => {
              const rTitle = `${r.id} ${r.host ? `[${r.host}]` : ""}`.trim();
              const childNodes = [];
              for (const mw of r.middlewares) {
                const mwTitle = `\u{1F6E1}\uFE0F ${mw}`;
                childNodes.push({
                  id: `router_${r.id}_mw_${mw}`,
                  label: mwTitle,
                  name: mwTitle,
                  type: "middleware",
                  kind: "middleware",
                  line: r.middlewareLines?.[mw] || r.line
                });
              }
              if (r.service) {
                const svcTitle = `\u2699\uFE0F ${r.service}`;
                childNodes.push({
                  id: `router_${r.id}_svc_${r.service}`,
                  label: svcTitle,
                  name: svcTitle,
                  type: "service",
                  kind: "service",
                  line: r.serviceLine || r.line
                });
              }
              return {
                id: `router_${r.id}`,
                label: rTitle,
                name: rTitle,
                type: "router",
                kind: "router",
                line: r.line,
                children: childNodes.length > 0 ? childNodes : void 0
              };
            })
          });
        }
        if (parsed.services.length > 0) {
          const title = `\u2699\uFE0F \u0421\u0435\u0440\u0432\u0438\u0441\u044B (${parsed.services.length})`;
          const line = parsed.sectionLines?.services || (parsed.services[0].line > 1 ? parsed.services[0].line - 1 : 1);
          rootNodes.push({
            id: "section_services",
            label: title,
            name: title,
            type: "section",
            kind: "section",
            line,
            children: parsed.services.map((s) => {
              const serverInfo = s.servers.length > 0 ? `(${s.servers[0]})` : "";
              const sTitle = `${s.id} ${serverInfo}`.trim();
              return {
                id: `svc_${s.id}`,
                label: sTitle,
                name: sTitle,
                type: "service",
                kind: "service",
                line: s.line
              };
            })
          });
        }
        if (parsed.middlewares.length > 0) {
          const title = `\u{1F6E1}\uFE0F Middlewares (${parsed.middlewares.length})`;
          const line = parsed.sectionLines?.middlewares || (parsed.middlewares[0].line > 1 ? parsed.middlewares[0].line - 1 : 1);
          rootNodes.push({
            id: "section_middlewares",
            label: title,
            name: title,
            type: "section",
            kind: "section",
            line,
            children: parsed.middlewares.map((m) => {
              const desc = m.summary || m.type;
              const mTitle = `${m.id} [${desc}]`;
              return {
                id: `mw_${m.id}`,
                label: mTitle,
                name: mTitle,
                type: "middleware",
                kind: "middleware",
                line: m.line
              };
            })
          });
        }
        return rootNodes;
      }
    };
  }

  // src/doctor.ts
  function runLocalAudit(index) {
    const issues = index.issues || [];
    const errorsCount = issues.filter((i) => i.severity === "error").length;
    const warningsCount = issues.filter((i) => i.severity === "warning").length;
    let overallStatus = "healthy";
    if (errorsCount > 0) {
      overallStatus = "error";
    } else if (warningsCount > 0) {
      overallStatus = "warning";
    }
    const localSummary = {
      routersCount: index.routers?.size || 0,
      servicesCount: index.services?.size || 0,
      middlewaresCount: index.middlewares?.size || 0,
      issuesCount: issues.length,
      errorsCount,
      warningsCount
    };
    return {
      timestamp: Date.now(),
      overallStatus,
      localSummary,
      issues,
      apiStatus: {
        checked: false,
        reachable: false,
        url: "",
        runtimeErrors: [],
        unloadedConfigs: []
      }
    };
  }
  async function queryTraefikApi(apiUrl, index, fetchFn = fetch) {
    const cleanUrl = (apiUrl || "http://localhost:8080").trim().replace(/\/+$/, "");
    const result = {
      checked: true,
      reachable: false,
      url: cleanUrl,
      runtimeErrors: [],
      unloadedConfigs: []
    };
    try {
      const verRes = await fetchFn(`${cleanUrl}/api/version`);
      if (!verRes.ok) {
        result.error = `HTTP ${verRes.status} ${verRes.statusText} from /api/version`;
        return result;
      }
      const verData = await verRes.json();
      result.reachable = true;
      result.version = verData.version ? `${verData.version}${verData.codename ? ` (${verData.codename})` : ""}` : "Unknown";
      result.startDate = verData.startDate;
      try {
        const ovRes = await fetchFn(`${cleanUrl}/api/overview`);
        if (ovRes.ok) {
          const ovData = await ovRes.json();
          if (ovData?.http) {
            result.overview = {
              httpRoutersTotal: ovData.http.routers?.total ?? 0,
              httpServicesTotal: ovData.http.services?.total ?? 0,
              httpMiddlewaresTotal: ovData.http.middlewares?.total ?? 0
            };
          }
        }
      } catch (_) {
      }
      try {
        const rawRes = await fetchFn(`${cleanUrl}/api/rawdata`);
        if (rawRes.ok) {
          const rawData = await rawRes.json();
          const routers = rawData?.routers || {};
          const services = rawData?.services || {};
          const middlewares = rawData?.middlewares || {};
          for (const [rName, rObj] of Object.entries(routers)) {
            if (rObj?.status === "disabled" || rObj?.err && rObj.err.length > 0) {
              result.runtimeErrors.push({
                type: "router",
                name: rName,
                status: rObj.status || "unknown",
                errors: Array.isArray(rObj.err) ? rObj.err : rObj.err ? [String(rObj.err)] : void 0
              });
            }
          }
          for (const [sName, sObj] of Object.entries(services)) {
            if (sObj?.status === "disabled" || sObj?.err && sObj.err.length > 0) {
              result.runtimeErrors.push({
                type: "service",
                name: sName,
                status: sObj.status || "unknown",
                errors: Array.isArray(sObj.err) ? sObj.err : sObj.err ? [String(sObj.err)] : void 0
              });
            }
          }
          for (const [mName, mObj] of Object.entries(middlewares)) {
            if (mObj?.status === "disabled" || mObj?.err && mObj.err.length > 0) {
              result.runtimeErrors.push({
                type: "middleware",
                name: mName,
                status: mObj.status || "unknown",
                errors: Array.isArray(mObj.err) ? mObj.err : mObj.err ? [String(mObj.err)] : void 0
              });
            }
          }
          if (index && index.routers) {
            const runtimeRouterKeys = new Set(Object.keys(routers));
            for (const [rId] of index.routers.entries()) {
              const matches = Array.from(runtimeRouterKeys).some(
                (k) => k === rId || k === `${rId}@file` || k.startsWith(`${rId}@`)
              );
              if (!matches) {
                result.unloadedConfigs.push(`\u0420\u043E\u0443\u0442\u0435\u0440 '${rId}' \u043D\u0430\u0439\u0434\u0435\u043D \u0432 \u0444\u0430\u0439\u043B\u0430\u0445, \u043D\u043E \u043D\u0435 \u0437\u0430\u0433\u0440\u0443\u0436\u0435\u043D \u0432 Traefik`);
              }
            }
          }
        }
      } catch (_) {
      }
      return result;
    } catch (err) {
      result.reachable = false;
      result.error = err?.message || String(err);
      return result;
    }
  }
  async function executeRemoteDoctorSsh(hostId, command = "docker exec traefik traefik healthcheck || traefik version", fetchFn = fetch) {
    const result = {
      checked: true,
      available: false,
      hostId,
      command
    };
    try {
      const res = await fetchFn("/api/ssh/exec", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-ConfigStudio-Web": "1"
        },
        body: JSON.stringify({
          hostId,
          cmd: command,
          timeoutSec: 10
        })
      });
      if (res.status === 404 || res.status === 501) {
        result.error = "\u042D\u043D\u0434\u043F\u043E\u0438\u043D\u0442 \u044F\u0434\u0440\u0430 POST /api/ssh/exec \u043D\u0435 \u043F\u043E\u0434\u0434\u0435\u0440\u0436\u0438\u0432\u0430\u0435\u0442\u0441\u044F \u0442\u0435\u043A\u0443\u0449\u0435\u0439 \u0432\u0435\u0440\u0441\u0438\u0435\u0439 \u0441\u0435\u0440\u0432\u0435\u0440\u0430 (\u0437\u0430\u043F\u043B\u0430\u043D\u0438\u0440\u043E\u0432\u0430\u043D \u0432 \u0441\u043F\u0440\u0438\u043D\u0442\u0435 v2.3 \u044F\u0434\u0440\u0430).";
        return result;
      }
      if (!res.ok) {
        const errText = await res.text();
        result.error = `HTTP ${res.status}: ${errText}`;
        return result;
      }
      const data = await res.json();
      result.available = true;
      result.exitCode = data.exitCode;
      result.stdout = data.stdout;
      result.stderr = data.stderr;
      result.durationMs = data.durationMs;
      return result;
    } catch (err) {
      result.error = err?.message || String(err);
      return result;
    }
  }

  // src/ui/doctorModal.ts
  function openDoctorModal(indexer, onOpenMatrix) {
    const cs = window.ConfigStudio;
    let issuesTableCtrl = null;
    let runtimeErrListCtrl = null;
    let unloadedListCtrl = null;
    const uiControllers = [];
    const cleanupDoctorControllers = () => {
      while (uiControllers.length > 0) {
        uiControllers.pop()?.destroy?.();
      }
      issuesTableCtrl?.destroy?.();
      issuesTableCtrl = null;
      runtimeErrListCtrl?.destroy?.();
      runtimeErrListCtrl = null;
      unloadedListCtrl?.destroy?.();
      unloadedListCtrl = null;
    };
    const modalCtrl = cs.ui.renderModal({
      id: "cs-traefik-doctor-overlay",
      title: "Traefik Doctor & Diagnostics",
      subtitle: "\u041B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0439 \u0430\u0443\u0434\u0438\u0442 \u0446\u0435\u043B\u043E\u0441\u0442\u043D\u043E\u0441\u0442\u0438 \u043A\u043E\u043D\u0444\u0438\u0433\u0443\u0440\u0430\u0446\u0438\u0438 \u0438 \u0441\u0432\u0435\u0440\u043A\u0430 \u0441 Traefik REST API",
      size: "xl",
      height: "full",
      allowMaximize: true,
      showFooter: true,
      footerJustify: "end",
      onClose: cleanupDoctorControllers
    });
    const modal = modalCtrl.bodyEl;
    modal.className = "flex-1 flex flex-col min-h-0";
    const defaultApiUrl = localStorage.getItem("cs_traefik_api_url") || "http://localhost:8080";
    let report = runLocalAudit(indexer.getIndex());
    let isCheckingApi = false;
    let activeDiagMode = "api";
    let remoteSshStatus = {
      checked: false,
      available: false,
      hostId: localStorage.getItem("cs_traefik_ssh_host") || "localhost",
      command: localStorage.getItem("cs_traefik_ssh_cmd") || "docker exec traefik traefik healthcheck"
    };
    let isExecutingSsh = false;
    function render() {
      cleanupDoctorControllers();
      const cs2 = window.ConfigStudio;
      const { localSummary, issues, apiStatus, overallStatus } = report;
      let badgeStatus = "success";
      let overallBadgeText = "HEALTHY: \u0412\u0441\u0435 \u0441\u0441\u044B\u043B\u043A\u0438 \u0438 \u043F\u0440\u0430\u0432\u0438\u043B\u0430 \u0432 \u043D\u043E\u0440\u043C\u0435";
      if (overallStatus === "error" || apiStatus.runtimeErrors.length > 0) {
        badgeStatus = "error";
        overallBadgeText = "ISSUES FOUND: \u041E\u0431\u043D\u0430\u0440\u0443\u0436\u0435\u043D\u044B \u043A\u0440\u0438\u0442\u0438\u0447\u0435\u0441\u043A\u0438\u0435 \u043E\u0448\u0438\u0431\u043A\u0438";
      } else if (overallStatus === "warning" || apiStatus.checked && !apiStatus.reachable) {
        badgeStatus = "warning";
        overallBadgeText = "WARNING: \u041E\u0431\u043D\u0430\u0440\u0443\u0436\u0435\u043D\u044B \u043F\u0440\u0435\u0434\u0443\u043F\u0440\u0435\u0436\u0434\u0435\u043D\u0438\u044F";
      }
      modalCtrl.headerActionsEl.innerHTML = `
      <div id="cs-doctor-status-host"></div>
      <div id="cs-doctor-rescan-host"></div>
    `;
      modal.innerHTML = `
      <!-- Metrics Row -->
      <div id="cs-doctor-metrics-host" class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4 shrink-0"></div>

      <!-- Main Scrollable Body -->
      <div class="cs-doctor-body">
        <!-- Section 1: Local Rules Audit -->
        <div class="cs-doctor-section">
          <div class="cs-section-header">
            <div class="cs-section-title">
              <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"/>
              </svg>
              \u041B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0439 \u0430\u0443\u0434\u0438\u0442 \u0446\u0435\u043B\u043E\u0441\u0442\u043D\u043E\u0441\u0442\u0438 \u0441\u0441\u044B\u043B\u043E\u043A (Local Linter)
            </div>
            <span class="cs-section-badge">${issues.length} \u043D\u0430\u0439\u0434\u0435\u043D\u043E</span>
          </div>

          ${issues.length === 0 ? `<div id="cs-doctor-clean-host"></div>` : `<div id="cs-doctor-issues-table-host"></div>`}
        </div>

        <!-- Section 2: Runtime Diagnostics (REST API & Remote SSH Exec) -->
        <div class="cs-doctor-section" style="margin-top: 20px;">
          <div class="cs-section-header">
            <div class="cs-section-title">
              <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 12h14M12 5l7 7-7 7"/>
              </svg>
              \u0414\u0438\u0430\u0433\u043D\u043E\u0441\u0442\u0438\u043A\u0430 \u0440\u0430\u043D\u0442\u0430\u0439\u043C\u0430 Traefik
            </div>
            <div id="cs-diag-tabs-host"></div>
          </div>

          ${activeDiagMode === "api" ? `
          <div class="flex flex-wrap items-center justify-end gap-2 mb-3">
            <div id="cs-doctor-api-url-host" class="w-full sm:w-72"></div>
            <div id="cs-doctor-test-api-host"></div>
          </div>

          <div class="cs-api-results-box">
            ${!apiStatus.checked ? `<div id="cs-doctor-api-hint-host"></div>` : apiStatus.reachable ? `
              <div id="cs-api-details-host" class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3"></div>

              ${apiStatus.runtimeErrors.length > 0 ? `
                <div class="cs-runtime-errors-alert">
                  <div class="cs-alert-title">\u041E\u0431\u043D\u0430\u0440\u0443\u0436\u0435\u043D\u044B \u043E\u0448\u0438\u0431\u043A\u0438 \u0440\u0430\u043D\u0442\u0430\u0439\u043C\u0430 Traefik (${apiStatus.runtimeErrors.length}):</div>
                  <div id="cs-doctor-runtime-errors-host"></div>
                </div>
              ` : `<div id="cs-doctor-api-ok-host"></div>`}

              ${apiStatus.unloadedConfigs.length > 0 ? `
                <div class="cs-runtime-warn-alert">
                  <div class="cs-alert-title">\u041D\u0435\u0441\u043E\u043E\u0442\u0432\u0435\u0442\u0441\u0442\u0432\u0438\u044F \u0444\u0430\u0439\u043B\u043E\u0432 \u0438 \u0440\u0430\u043D\u0442\u0430\u0439\u043C\u0430 (${apiStatus.unloadedConfigs.length}):</div>
                  <div id="cs-doctor-unloaded-host"></div>
                </div>
              ` : ""}
            ` : `<div id="cs-doctor-api-err-host"></div>`}
          </div>
          ` : `
          <div class="cs-ssh-exec-box">
            <div class="flex flex-wrap items-center gap-2 mb-3">
              <div id="cs-doctor-ssh-host-host" class="w-44"></div>
              <div id="cs-doctor-ssh-cmd-host" class="flex-1 min-w-[220px]"></div>
              <div id="cs-doctor-run-ssh-host"></div>
            </div>

            ${!remoteSshStatus.checked ? `<div id="cs-doctor-ssh-hint-host"></div>` : remoteSshStatus.available ? `
              <div id="cs-doctor-ssh-ok-host" class="mb-2"></div>
              <div id="cs-doctor-ssh-log-host"></div>
            ` : `<div id="cs-doctor-ssh-err-host"></div>`}
          </div>
          `}
        </div>
      </div>
    `;
      modalCtrl.footerEl.innerHTML = `
      <div class="flex justify-end gap-2 w-full">
        <div id="cs-doctor-matrix-host"></div>
        <div id="cs-doctor-dashboard-host"></div>
        <div id="cs-doctor-close-host"></div>
      </div>
    `;
      const statusHost = modalCtrl.headerActionsEl.querySelector("#cs-doctor-status-host");
      if (statusHost) {
        uiControllers.push(
          cs2.ui.renderStatusBadge(statusHost, {
            text: overallBadgeText,
            status: badgeStatus,
            dot: true,
            size: "xs"
          })
        );
      }
      const metricsHost = modal.querySelector("#cs-doctor-metrics-host");
      if (metricsHost) {
        const mountMetric = (cfg) => {
          const slot = document.createElement("div");
          metricsHost.appendChild(slot);
          uiControllers.push(cs2.ui.renderStatCard(slot, cfg));
        };
        mountMetric({ label: "\u041C\u0430\u0440\u0448\u0440\u0443\u0442\u0438\u0437\u0430\u0442\u043E\u0440\u044B (Routers)", value: localSummary.routersCount, tone: "neutral", dense: true });
        mountMetric({ label: "\u0421\u0435\u0440\u0432\u0438\u0441\u044B \u0431\u044D\u043A\u0435\u043D\u0434\u0430 (Services)", value: localSummary.servicesCount, tone: "neutral", dense: true });
        mountMetric({ label: "\u041F\u0440\u0430\u0432\u0438\u043B\u0430 (Middlewares)", value: localSummary.middlewaresCount, tone: "neutral", dense: true });
        mountMetric({
          label: `\u0417\u0430\u043C\u0435\u0447\u0430\u043D\u0438\u0439 (${localSummary.errorsCount} \u043E\u0448., ${localSummary.warningsCount} \u043F\u0440\u0435\u0434.)`,
          value: localSummary.issuesCount,
          tone: localSummary.errorsCount > 0 ? "error" : localSummary.warningsCount > 0 ? "warning" : "success",
          dense: true
        });
      }
      const cleanHost = modal.querySelector("#cs-doctor-clean-host");
      if (cleanHost) {
        uiControllers.push(
          cs2.ui.renderEmptyState(cleanHost, {
            title: "\u041E\u0448\u0438\u0431\u043E\u043A \u0446\u0435\u043B\u043E\u0441\u0442\u043D\u043E\u0441\u0442\u0438 \u043D\u0435 \u043E\u0431\u043D\u0430\u0440\u0443\u0436\u0435\u043D\u043E",
            description: "\u0412\u0441\u0435 \u0441\u0441\u044B\u043B\u043A\u0438 \u043D\u0430 middlewares (@file) \u0438 \u0431\u044D\u043A\u0435\u043D\u0434-\u0441\u0435\u0440\u0432\u0438\u0441\u044B \u0432\u0430\u043B\u0438\u0434\u043D\u044B. \u041A\u043E\u043B\u043B\u0438\u0437\u0438\u0439 Host() \u043D\u0430 \u043E\u0434\u0438\u043D\u0430\u043A\u043E\u0432\u044B\u0445 EntryPoints \u0431\u0435\u0437 \u043F\u0440\u0438\u043E\u0440\u0438\u0442\u0435\u0442\u0430 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u043E."
          })
        );
      }
      const diagTabsHost = modal.querySelector("#cs-diag-tabs-host");
      if (diagTabsHost) {
        uiControllers.push(
          cs2.ui.renderPillTabs(diagTabsHost, {
            variant: "segmented",
            size: "sm",
            activeId: activeDiagMode,
            items: [
              { id: "api", label: "REST API (8080)" },
              { id: "ssh", label: "Remote SSH Exec" }
            ],
            onChange: (id) => {
              const nextMode = id === "ssh" ? "ssh" : "api";
              if (activeDiagMode !== nextMode) {
                activeDiagMode = nextMode;
                render();
              }
            }
          })
        );
      }
      const apiHintHost = modal.querySelector("#cs-doctor-api-hint-host");
      if (apiHintHost) {
        uiControllers.push(
          cs2.ui.renderCallout(apiHintHost, {
            variant: "info",
            html: "\u041D\u0430\u0436\u043C\u0438\u0442\u0435 <strong>\xAB\u041F\u0440\u043E\u0432\u0435\u0440\u0438\u0442\u044C API\xBB</strong> \u0434\u043B\u044F \u043F\u0440\u044F\u043C\u043E\u0433\u043E \u0437\u0430\u043F\u0440\u043E\u0441\u0430 \u043A \u0440\u0430\u043D\u0442\u0430\u0439\u043C\u0443 Traefik (\u044D\u043D\u0434\u043F\u043E\u0438\u043D\u0442\u044B <code>/api/version</code>, <code>/api/overview</code>, <code>/api/rawdata</code>)."
          })
        );
      }
      const apiDetailsHost = modal.querySelector("#cs-api-details-host");
      if (apiDetailsHost && apiStatus.checked && apiStatus.reachable) {
        const mountDetail = (label, value) => {
          const slot = document.createElement("div");
          apiDetailsHost.appendChild(slot);
          uiControllers.push(cs2.ui.renderStatCard(slot, { label, value, tone: "info", dense: true }));
        };
        mountDetail("\u0412\u0435\u0440\u0441\u0438\u044F Traefik", apiStatus.version || "Unknown");
        mountDetail("\u0410\u043A\u0442\u0438\u0432\u043D\u044B\u0445 Routers (HTTP)", apiStatus.overview?.httpRoutersTotal ?? "\u043D/\u0434");
        mountDetail("\u0410\u043A\u0442\u0438\u0432\u043D\u044B\u0445 Services (HTTP)", apiStatus.overview?.httpServicesTotal ?? "\u043D/\u0434");
        mountDetail("\u0410\u043A\u0442\u0438\u0432\u043D\u044B\u0445 Middlewares (HTTP)", apiStatus.overview?.httpMiddlewaresTotal ?? "\u043D/\u0434");
      }
      const apiOkHost = modal.querySelector("#cs-doctor-api-ok-host");
      if (apiOkHost) {
        uiControllers.push(
          cs2.ui.renderCallout(apiOkHost, {
            variant: "success",
            message: "\u0412\u0441\u0435 \u043A\u043E\u043D\u0444\u0438\u0433\u0443\u0440\u0430\u0446\u0438\u0438 \u0432 \u043F\u0430\u043C\u044F\u0442\u0438 Traefik \u0440\u0430\u0431\u043E\u0442\u0430\u044E\u0442 \u0448\u0442\u0430\u0442\u043D\u043E (\u0441\u0442\u0430\u0442\u0443\u0441 enabled, 0 \u043E\u0448\u0438\u0431\u043E\u043A \u043A\u043E\u043C\u043F\u0438\u043B\u044F\u0446\u0438\u0438)."
          })
        );
      }
      const apiErrHost = modal.querySelector("#cs-doctor-api-err-host");
      if (apiErrHost) {
        uiControllers.push(
          cs2.ui.renderCallout(apiErrHost, {
            variant: "error",
            title: `Traefik API \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D \u043F\u043E \u0430\u0434\u0440\u0435\u0441\u0443: ${apiStatus.url}`,
            html: `<div>${escapeHtml(apiStatus.error || "Connection failed")}</div><div class="mt-1 text-[11px] opacity-80">\u0423\u0431\u0435\u0434\u0438\u0442\u0435\u0441\u044C, \u0447\u0442\u043E Traefik \u0437\u0430\u043F\u0443\u0449\u0435\u043D \u0438 \u0432 \u0435\u0433\u043E \u043A\u043E\u043D\u0444\u0438\u0433\u0443\u0440\u0430\u0446\u0438\u0438 \u0440\u0430\u0437\u0440\u0435\u0448\u0435\u043D REST API: <code>api: { insecure: true, dashboard: true }</code> (\u043F\u043E\u0440\u0442 8080 \u043F\u043E \u0443\u043C\u043E\u043B\u0447\u0430\u043D\u0438\u044E).</div>`
          })
        );
      }
      const sshHintHost = modal.querySelector("#cs-doctor-ssh-hint-host");
      if (sshHintHost) {
        uiControllers.push(
          cs2.ui.renderCallout(sshHintHost, {
            variant: "info",
            html: "\u0423\u0434\u0430\u043B\u0435\u043D\u043D\u0430\u044F \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0430 \u043A\u043E\u043D\u0444\u0438\u0433\u0443\u0440\u0430\u0446\u0438\u0438 \u0438 \u0437\u0434\u043E\u0440\u043E\u0432\u044C\u044F \u043A\u043E\u043D\u0442\u0435\u0439\u043D\u0435\u0440\u0430 Traefik \u0447\u0435\u0440\u0435\u0437 \u044D\u043D\u0434\u043F\u043E\u0438\u043D\u0442 \u044F\u0434\u0440\u0430 <code>POST /api/ssh/exec</code>. \u0412\u044B\u043F\u043E\u043B\u043D\u044F\u0435\u0442 <code>traefik healthcheck</code> \u0438\u043B\u0438 <code>traefik version</code> \u043D\u0430 \u0443\u0434\u0430\u043B\u0435\u043D\u043D\u043E\u043C \u0441\u0435\u0440\u0432\u0435\u0440\u0435."
          })
        );
      }
      const sshOkHost = modal.querySelector("#cs-doctor-ssh-ok-host");
      if (sshOkHost) {
        uiControllers.push(
          cs2.ui.renderCallout(sshOkHost, {
            variant: "success",
            html: `\u041A\u043E\u043C\u0430\u043D\u0434\u0430 \u0432\u044B\u043F\u043E\u043B\u043D\u0435\u043D\u0430 \u043D\u0430 \u0443\u0437\u043B\u0435 <strong>${escapeHtml(remoteSshStatus.hostId || "")}</strong> (\u041A\u043E\u0434: ${remoteSshStatus.exitCode}, \u0412\u0440\u0435\u043C\u044F: ${remoteSshStatus.durationMs}ms)`
          })
        );
      }
      const sshLogHost = modal.querySelector("#cs-doctor-ssh-log-host");
      if (sshLogHost) {
        uiControllers.push(
          cs2.ui.renderCodeBlock(sshLogHost, {
            code: remoteSshStatus.stdout || remoteSshStatus.stderr || "No output",
            language: "bash",
            copyable: true,
            wrap: true,
            maxHeight: "200px"
          })
        );
      }
      const sshErrHost = modal.querySelector("#cs-doctor-ssh-err-host");
      if (sshErrHost) {
        uiControllers.push(
          cs2.ui.renderCallout(sshErrHost, {
            variant: "warning",
            title: "\u041E\u0448\u0438\u0431\u043A\u0430 \u0432\u044B\u043F\u043E\u043B\u043D\u0435\u043D\u0438\u044F \u0443\u0434\u0430\u043B\u0435\u043D\u043D\u043E\u0439 \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 SSH",
            message: remoteSshStatus.error || "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0432\u044B\u043F\u043E\u043B\u043D\u0438\u0442\u044C \u0443\u0434\u0430\u043B\u0435\u043D\u043D\u0443\u044E \u043A\u043E\u043C\u0430\u043D\u0434\u0443"
          })
        );
      }
      const issuesHost = modal.querySelector("#cs-doctor-issues-table-host");
      if (issuesHost && issues.length > 0) {
        issuesTableCtrl = cs2.ui.renderTable(issuesHost, {
          dense: true,
          maxHeight: "36vh",
          rowKey: (iss, idx) => `${iss.code}:${iss.file}:${iss.line}:${idx}`,
          columns: [
            {
              key: "severity",
              label: "\u0421\u0442\u0430\u0442\u0443\u0441",
              width: "100px",
              sortable: true,
              render: (iss) => ({
                badge: {
                  text: iss.severity.toUpperCase(),
                  variant: iss.severity === "error" ? "error" : "warning",
                  size: "sm"
                }
              })
            },
            {
              key: "code",
              label: "\u041A\u043E\u0434 \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438",
              width: "170px",
              sortable: true,
              render: (iss) => ({ html: `<code>${escapeHtml(iss.code)}</code>` })
            },
            {
              key: "message",
              label: "\u041E\u043F\u0438\u0441\u0430\u043D\u0438\u0435 \u043F\u0440\u043E\u0431\u043B\u0435\u043C\u044B",
              render: (iss) => iss.message
            },
            {
              key: "file",
              label: "\u0424\u0430\u0439\u043B \u0438 \u0441\u0442\u0440\u043E\u043A\u0430",
              width: "220px",
              hideBelow: "md",
              render: (iss) => ({
                html: `<code class="cs-traefik-file-link">${escapeHtml(iss.file)}:${iss.line}</code>`
              })
            },
            {
              key: "actions",
              label: "\u0414\u0435\u0439\u0441\u0442\u0432\u0438\u0435",
              width: "90px",
              align: "center",
              render: (iss) => ({
                actions: [
                  {
                    label: "\u041F\u0435\u0440\u0435\u0439\u0442\u0438",
                    variant: "secondary",
                    size: "xs",
                    onClick: () => {
                      if (cs2?.openFile) {
                        cs2.openFile(iss.file, { line: Number(iss.line) || 1, highlight: true });
                        modalCtrl.close();
                      }
                    }
                  }
                ]
              })
            }
          ],
          data: issues
        });
      }
      const runtimeErrHost = modal.querySelector("#cs-doctor-runtime-errors-host");
      if (runtimeErrHost && apiStatus.runtimeErrors.length > 0) {
        runtimeErrListCtrl = cs2.ui.renderList(runtimeErrHost, {
          variant: "cards",
          dense: true,
          scrollable: true,
          maxHeight: "200px",
          items: apiStatus.runtimeErrors.map((err) => ({
            tone: "error",
            title: `[${err.type.toUpperCase()}] ${err.name}`,
            badges: [{ text: err.status || "disabled", variant: "error", size: "xs" }],
            subtitle: err.errors?.join("; ") || "\u041E\u0442\u043A\u043B\u044E\u0447\u0435\u043D \u0438\u043B\u0438 \u0441\u043E\u0434\u0435\u0440\u0436\u0438\u0442 \u043E\u0448\u0438\u0431\u043A\u0443 \u043A\u043E\u043C\u043F\u0438\u043B\u044F\u0446\u0438\u0438"
          }))
        });
      }
      const unloadedHost = modal.querySelector("#cs-doctor-unloaded-host");
      if (unloadedHost && apiStatus.unloadedConfigs.length > 0) {
        unloadedListCtrl = cs2.ui.renderList(unloadedHost, {
          variant: "rows",
          dense: true,
          scrollable: true,
          maxHeight: "160px",
          items: apiStatus.unloadedConfigs.map((u) => ({
            tone: "warning",
            title: u
          }))
        });
      }
      bindEvents();
    }
    function bindEvents() {
      const cs2 = window.ConfigStudio;
      const close = () => modalCtrl.close();
      uiControllers.push(
        cs2.ui.renderButton(modalCtrl.footerEl.querySelector("#cs-doctor-matrix-host"), {
          label: "\u041C\u0430\u0442\u0440\u0438\u0446\u0430 \u043F\u0440\u0430\u0432\u0438\u043B",
          variant: "secondary",
          size: "sm",
          onClick: () => {
            close();
            if (onOpenMatrix) onOpenMatrix();
          }
        }),
        cs2.ui.renderButton(modalCtrl.footerEl.querySelector("#cs-doctor-dashboard-host"), {
          label: "\u041E\u0442\u043A\u0440\u044B\u0442\u044C Dashboard",
          variant: "secondary",
          size: "sm",
          onClick: () => {
            const url = (apiUrlCtrl?.getValue?.().trim() || report.apiStatus.url || defaultApiUrl).replace(/\/+$/, "");
            window.open(`${url}/dashboard/`, "_blank");
          }
        }),
        cs2.ui.renderButton(modalCtrl.footerEl.querySelector("#cs-doctor-close-host"), {
          label: "\u0417\u0430\u043A\u0440\u044B\u0442\u044C",
          variant: "primary",
          size: "sm",
          onClick: close
        }),
        cs2.ui.renderButton(modalCtrl.headerActionsEl.querySelector("#cs-doctor-rescan-host"), {
          label: "\u21BB \u041F\u0435\u0440\u0435\u0441\u043A\u0430\u043D\u0438\u0440\u043E\u0432\u0430\u0442\u044C",
          title: "\u041E\u0431\u043D\u043E\u0432\u0438\u0442\u044C \u0430\u0443\u0434\u0438\u0442",
          variant: "secondary",
          size: "xs",
          onClick: async () => {
            await indexer.scanWorkspace();
            report = runLocalAudit(indexer.getIndex());
            render();
          }
        })
      );
      const apiUrlHost = modal.querySelector("#cs-doctor-api-url-host");
      const apiUrlCtrl = apiUrlHost ? cs2.ui.renderInput(apiUrlHost, {
        value: report.apiStatus.url || defaultApiUrl,
        placeholder: "http://localhost:8080"
      }) : null;
      if (apiUrlCtrl) uiControllers.push(apiUrlCtrl);
      const testApiHost = modal.querySelector("#cs-doctor-test-api-host");
      if (testApiHost) {
        uiControllers.push(
          cs2.ui.renderButton(testApiHost, {
            label: isCheckingApi ? "\u041F\u0440\u043E\u0432\u0435\u0440\u043A\u0430..." : "\u041F\u0440\u043E\u0432\u0435\u0440\u0438\u0442\u044C API",
            variant: "primary",
            size: "sm",
            loading: isCheckingApi,
            disabled: isCheckingApi,
            onClick: async () => {
              const url = apiUrlCtrl?.getValue?.().trim() || "http://localhost:8080";
              localStorage.setItem("cs_traefik_api_url", url);
              isCheckingApi = true;
              render();
              try {
                const nextApiStatus = await queryTraefikApi(url, indexer.getIndex());
                report.apiStatus = nextApiStatus;
              } catch (err) {
                report.apiStatus = {
                  checked: true,
                  reachable: false,
                  url,
                  runtimeErrors: [],
                  unloadedConfigs: [],
                  error: err?.message || String(err)
                };
              } finally {
                isCheckingApi = false;
                render();
              }
            }
          })
        );
      }
      const sshHostMount = modal.querySelector("#cs-doctor-ssh-host-host");
      const sshHostCtrl = sshHostMount ? cs2.ui.renderInput(sshHostMount, {
        value: remoteSshStatus.hostId || "localhost",
        placeholder: "Host ID / localhost"
      }) : null;
      if (sshHostCtrl) uiControllers.push(sshHostCtrl);
      const sshCmdMount = modal.querySelector("#cs-doctor-ssh-cmd-host");
      const sshCmdCtrl = sshCmdMount ? cs2.ui.renderInput(sshCmdMount, {
        value: remoteSshStatus.command || "docker exec traefik traefik healthcheck",
        placeholder: "docker exec traefik traefik healthcheck",
        className: "font-mono"
      }) : null;
      if (sshCmdCtrl) uiControllers.push(sshCmdCtrl);
      const runSshHost = modal.querySelector("#cs-doctor-run-ssh-host");
      if (runSshHost) {
        uiControllers.push(
          cs2.ui.renderButton(runSshHost, {
            label: isExecutingSsh ? "\u0412\u044B\u043F\u043E\u043B\u043D\u0435\u043D\u0438\u0435..." : "\u0417\u0430\u043F\u0443\u0441\u0442\u0438\u0442\u044C SSH Exec",
            variant: "primary",
            size: "sm",
            loading: isExecutingSsh,
            disabled: isExecutingSsh,
            onClick: async () => {
              const hostId = sshHostCtrl?.getValue?.().trim() || "localhost";
              const cmd = sshCmdCtrl?.getValue?.().trim() || "docker exec traefik traefik healthcheck";
              localStorage.setItem("cs_traefik_ssh_host", hostId);
              localStorage.setItem("cs_traefik_ssh_cmd", cmd);
              isExecutingSsh = true;
              render();
              try {
                const res = await executeRemoteDoctorSsh(hostId, cmd);
                remoteSshStatus = res;
              } catch (err) {
                remoteSshStatus = {
                  checked: true,
                  available: false,
                  hostId,
                  command: cmd,
                  error: err?.message || String(err)
                };
              } finally {
                isExecutingSsh = false;
                render();
              }
            }
          })
        );
      }
    }
    render();
  }
  function escapeHtml(str) {
    if (!str) return "";
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // src/ui/matrixModal.ts
  function openMatrixModal(indexer, onOpenWizard, onOpenDoctor) {
    const cs = window.ConfigStudio;
    let isAlive = true;
    let currentFilter = "all";
    let currentSearch = "";
    let tableCtrl = null;
    let issuesListCtrl = null;
    let loadingCtrl = null;
    const uiControllers = [];
    const cleanupControllers = () => {
      loadingCtrl?.destroy?.();
      loadingCtrl = null;
      while (uiControllers.length > 0) uiControllers.pop()?.destroy?.();
    };
    const modalCtrl = cs.ui.renderModal({
      id: "cs-traefik-matrix-overlay",
      title: "\u041C\u0430\u0442\u0440\u0438\u0446\u0430 \u043F\u0440\u0430\u0432\u0438\u043B Traefik",
      subtitle: "Multi-File Directory Provider",
      size: "xxl",
      height: "full",
      allowMaximize: true,
      scrollable: false,
      onClose: () => {
        isAlive = false;
        cleanupControllers();
        tableCtrl?.destroy?.();
        tableCtrl = null;
        issuesListCtrl?.destroy?.();
        issuesListCtrl = null;
      }
    });
    const modal = modalCtrl.bodyEl;
    modal.className = "flex-1 flex flex-col min-h-0";
    indexer.scanWorkspace().then(() => {
      if (isAlive) {
        renderContent();
      }
    });
    function renderContent() {
      cleanupControllers();
      const index = indexer.getIndex();
      if (!index) {
        modal.innerHTML = "";
        loadingCtrl = cs.ui.renderEmptyState(modal, {
          loading: true,
          loadingText: "\u0421\u043A\u0430\u043D\u0438\u0440\u043E\u0432\u0430\u043D\u0438\u0435 Traefik \u043A\u043E\u043D\u0444\u0438\u0433\u0443\u0440\u0430\u0446\u0438\u0439..."
        });
        return;
      }
      const routers = Array.from(index.routers.values());
      const middlewares = Array.from(index.middlewares.values());
      const services = Array.from(index.services.values());
      const issues = index.issues || [];
      const errorCount = issues.filter((i) => i.severity === "error").length;
      const warnCount = issues.filter((i) => i.severity === "warning").length;
      modalCtrl.setSubtitle(`Multi-File Directory Provider \u2022 ${index.files.length} \u0444\u0430\u0439\u043B\u043E\u0432 \u043A\u043E\u043D\u0444\u0438\u0433\u0443\u0440\u0430\u0446\u0438\u0438`);
      modalCtrl.headerActionsEl.innerHTML = `
      <div id="cs-traefik-btn-doctor-host"></div>
      <div id="cs-traefik-btn-new-service-host"></div>
      <div id="cs-traefik-btn-rescan-host"></div>
    `;
      modal.innerHTML = `
      <div id="cs-traefik-stats-host" class="grid grid-cols-2 md:grid-cols-4 gap-3 px-4 pt-3 shrink-0"></div>
      <div id="cs-traefik-filter-host" class="px-4 py-3 shrink-0"></div>

      ${issues.length > 0 ? `
        <div class="cs-traefik-issues-banner">
          <div class="cs-traefik-issues-title">
            <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/>
            </svg>
            \u041E\u0431\u043D\u0430\u0440\u0443\u0436\u0435\u043D\u043E \u043F\u0440\u043E\u0431\u043B\u0435\u043C: ${issues.length}
          </div>
          <div id="cs-traefik-issues-host"></div>
        </div>
      ` : ""}

      <div id="cs-traefik-table-host" class="flex-1 min-h-0 px-4 pb-4"></div>
    `;
      const statsHost = modal.querySelector("#cs-traefik-stats-host");
      if (statsHost) {
        const mountStat = (cfg) => {
          const slot = document.createElement("div");
          statsHost.appendChild(slot);
          uiControllers.push(cs.ui.renderStatCard(slot, cfg));
        };
        mountStat({ label: "\u041C\u0430\u0440\u0448\u0440\u0443\u0442\u0438\u0437\u0430\u0442\u043E\u0440\u043E\u0432", value: routers.length, tone: "neutral", dense: true });
        mountStat({ label: "\u0421\u0435\u0440\u0432\u0438\u0441\u043E\u0432 \u0431\u044D\u043A\u0435\u043D\u0434\u0430", value: services.length, tone: "neutral", dense: true });
        mountStat({ label: "Middlewares", value: middlewares.length, tone: "neutral", dense: true });
        mountStat({
          label: errorCount > 0 ? "\u041E\u0448\u0438\u0431\u043E\u043A \u0441\u0441\u044B\u043B\u043E\u043A" : warnCount > 0 ? "\u041F\u0440\u0435\u0434\u0443\u043F\u0440\u0435\u0436\u0434\u0435\u043D\u0438\u0439" : "\u0412\u0441\u0435 \u0441\u0441\u044B\u043B\u043A\u0438 \u0432\u0430\u043B\u0438\u0434\u043D\u044B",
          value: errorCount + warnCount,
          tone: errorCount > 0 ? "error" : warnCount > 0 ? "warning" : "success",
          dense: true
        });
      }
      const issuesHost = modal.querySelector("#cs-traefik-issues-host");
      issuesListCtrl?.destroy?.();
      issuesListCtrl = null;
      if (issuesHost && index.issues.length > 0) {
        issuesListCtrl = cs.ui.renderList(issuesHost, {
          variant: "rows",
          dense: true,
          scrollable: true,
          maxHeight: "110px",
          items: index.issues.map((iss) => ({
            tone: iss.severity === "error" ? "error" : "warning",
            interactive: true,
            leading: {
              badge: {
                text: iss.code,
                variant: iss.severity === "error" ? "error" : "warning",
                size: "xs"
              }
            },
            title: iss.message,
            actions: [
              {
                label: `${getBasename(iss.file)}:${iss.line}`,
                variant: "ghost",
                size: "xs",
                onClick: () => {
                  cs.openFile?.(iss.file, { line: iss.line, highlight: true });
                  closeModal();
                }
              }
            ],
            onClick: () => {
              cs.openFile?.(iss.file, { line: iss.line, highlight: true });
              closeModal();
            }
          }))
        });
      }
      const filterRouters = (searchQuery = "", filterMode = "all") => {
        const query = searchQuery.toLowerCase().trim();
        return routers.filter((r) => {
          if (filterMode === "tls" && !r.tls) return false;
          if (filterMode === "issues") {
            const hasIssue = index.issues?.some(
              (i) => i.file === r.file && (i.line === r.line || i.message.includes(r.id))
            );
            if (!hasIssue) return false;
          }
          if (!query) return true;
          return r.id.toLowerCase().includes(query) || r.host && r.host.toLowerCase().includes(query) || r.rule.toLowerCase().includes(query) || r.service.toLowerCase().includes(query) || r.file.toLowerCase().includes(query) || r.middlewares.some((m) => m.toLowerCase().includes(query));
        });
      };
      const tableHost = modal.querySelector("#cs-traefik-table-host");
      tableCtrl?.destroy?.();
      tableCtrl = cs.ui.renderTable(tableHost, {
        rowKey: (r) => `${r.file}:${r.line}:${r.id}`,
        dense: true,
        fillHeight: true,
        emptyTitle: "\u041C\u0430\u0440\u0448\u0440\u0443\u0442\u0438\u0437\u0430\u0442\u043E\u0440\u044B \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u044B",
        afterRender: () => attachJumpHandlers(),
        columns: [
          {
            key: "status",
            label: "\u0421\u0442\u0430\u0442\u0443\u0441",
            width: "60px",
            align: "center",
            render: (r) => {
              const routerIssues = index.issues?.filter((i) => i.file === r.file && (i.line === r.line || i.message.includes(r.id))) || [];
              const dotStatus = routerIssues.length > 0 ? routerIssues.some((i) => i.severity === "error") ? "error" : "warning" : "online";
              return {
                statusDot: {
                  status: dotStatus,
                  title: dotStatus === "online" ? "\u0412\u0430\u043B\u0438\u0434\u0435\u043D" : "\u0415\u0441\u0442\u044C \u043F\u0440\u043E\u0431\u043B\u0435\u043C\u044B"
                }
              };
            }
          },
          {
            key: "id",
            label: "\u041C\u0430\u0440\u0448\u0440\u0443\u0442\u0438\u0437\u0430\u0442\u043E\u0440 & \u0424\u0430\u0439\u043B",
            sortable: true,
            sortValue: (r) => r.id,
            render: (r) => ({
              html: `<div class="cs-traefik-cell-main">
              <span class="cs-traefik-router-name">${escapeHtml2(r.id)}</span>
              <span class="cs-traefik-file-link" data-file="${escapeHtml2(r.file)}" data-line="${r.line}">
                ${escapeHtml2(getBasename(r.file))}:${r.line}
              </span>
            </div>`
            })
          },
          {
            key: "rule",
            label: "\u0425\u043E\u0441\u0442 / \u041F\u0440\u0430\u0432\u0438\u043B\u043E",
            sortable: true,
            sortValue: (r) => r.host || r.rule,
            render: (r) => ({
              html: `<div class="cs-traefik-cell-host" title="${escapeHtml2(r.rule)}">
              ${r.host ? `<span class="cs-traefik-host-text">${escapeHtml2(r.host)}</span>` : `<code class="cs-traefik-rule-code">${escapeHtml2(r.rule)}</code>`}
            </div>`
            })
          },
          {
            key: "entryPoints",
            label: "EntryPoints",
            hideBelow: "sm",
            render: (r) => ({
              html: r.entryPoints.map((ep) => `<span class="cs-traefik-ep-badge">${escapeHtml2(ep)}</span>`).join(" ") || "\u2014"
            })
          },
          {
            key: "tls",
            label: "TLS",
            sortable: true,
            sortValue: (r) => r.tls ? r.certResolver || "TLS" : "HTTP",
            render: (r) => ({
              badge: r.tls ? { text: r.certResolver || "TLS", variant: "success", size: "sm" } : { text: "HTTP", variant: "neutral", size: "sm" }
            })
          },
          {
            key: "service",
            label: "\u0411\u044D\u043A\u0435\u043D\u0434 (Service)",
            sortable: true,
            sortValue: (r) => r.service,
            render: (r) => {
              const svc = index.services.get(r.service.replace(/@file$/, ""));
              const backendUrls = svc?.servers?.join(", ") || "\u2014";
              return {
                html: `<div class="cs-traefik-backend-cell">
                <span class="cs-traefik-svc-name" title="${svc ? `${escapeHtml2(getBasename(svc.file))}:${svc.line}` : "\u041D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D"}" data-file="${escapeHtml2(svc?.file || r.file)}" data-line="${svc?.line || r.serviceLine || r.line}">
                  ${escapeHtml2(r.service)}
                </span>
                <span class="cs-traefik-backend-url" title="${escapeHtml2(backendUrls)}">${escapeHtml2(backendUrls)}</span>
              </div>`
              };
            }
          },
          {
            key: "middlewares",
            label: "Middlewares",
            hideBelow: "md",
            render: (r) => {
              if (r.middlewares.length === 0) return "\u2014";
              const mwBadges = r.middlewares.map((mw) => {
                const clean = mw.replace(/@file$/, "");
                const exists = index.middlewares.has(clean);
                const mwDef = index.middlewares.get(clean);
                const title = exists ? `${clean} (${mwDef?.summary || mwDef?.type})` : `\u041E\u0428\u0418\u0411\u041A\u0410: Middleware '${clean}' \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D \u0432 \u043F\u0440\u0430\u0432\u0438\u043B\u0430\u0445!`;
                return `<span class="cs-traefik-mw-badge ${exists ? "valid" : "invalid"}" title="${escapeHtml2(title)}" data-mw="${escapeHtml2(mw)}" data-file="${escapeHtml2(r.file)}" data-line="${r.middlewareLines?.[mw] || r.line}">
                ${escapeHtml2(clean)}${!exists ? '<span class="cs-mw-broken">\u2716</span>' : ""}
              </span>`;
              });
              return { html: `<div class="cs-traefik-mw-list">${mwBadges.join("")}</div>` };
            }
          },
          {
            key: "actions",
            label: "\u0414\u0435\u0439\u0441\u0442\u0432\u0438\u0435",
            align: "right",
            render: (r) => ({
              actions: [
                {
                  label: "\u041E\u0442\u043A\u0440\u044B\u0442\u044C \u2192",
                  variant: "secondary",
                  size: "xs",
                  onClick: () => {
                    cs.openFile?.(r.file, { line: r.line, highlight: true });
                    closeModal();
                  }
                }
              ]
            })
          }
        ],
        data: filterRouters(currentSearch, currentFilter)
      });
      const filterHost = modal.querySelector("#cs-traefik-filter-host");
      if (filterHost) {
        const filterCtrl = cs.ui.renderFilterBar(filterHost, {
          searchValue: currentSearch,
          searchPlaceholder: "\u041F\u043E\u0438\u0441\u043A \u043F\u043E \u0438\u043C\u0435\u043D\u0438, \u0445\u043E\u0441\u0442\u0443, \u0431\u044D\u043A\u0435\u043D\u0434\u0443 \u0438\u043B\u0438 middleware...",
          onSearchChange: (val) => {
            currentSearch = val;
            tableCtrl?.setRows?.(filterRouters(currentSearch, currentFilter));
          },
          tabs: [
            { id: "all", label: "\u0412\u0441\u0435", badge: routers.length },
            { id: "tls", label: "TLS", badge: routers.filter((r) => r.tls).length },
            { id: "issues", label: "\u041F\u0440\u043E\u0431\u043B\u0435\u043C\u044B", badge: issues.length, badgeColor: issues.length > 0 ? "red" : "gray" }
          ],
          activeTabId: currentFilter,
          onTabChange: (id) => {
            currentFilter = id || "all";
            filterCtrl.setActiveTabId(currentFilter);
            tableCtrl?.setRows?.(filterRouters(currentSearch, currentFilter));
          }
        });
        uiControllers.push(filterCtrl);
      }
      uiControllers.push(
        cs.ui.renderButton(modalCtrl.headerActionsEl.querySelector("#cs-traefik-btn-doctor-host"), {
          label: "Traefik Doctor",
          title: "\u0417\u0430\u043F\u0443\u0441\u0442\u0438\u0442\u044C \u0434\u0438\u0430\u0433\u043D\u043E\u0441\u0442\u0438\u043A\u0443 Traefik Doctor",
          variant: "secondary",
          size: "xs",
          onClick: () => {
            closeModal();
            if (onOpenDoctor) onOpenDoctor();
          }
        }),
        cs.ui.renderButton(modalCtrl.headerActionsEl.querySelector("#cs-traefik-btn-new-service-host"), {
          label: "+ \u041D\u043E\u0432\u044B\u0439 \u0441\u0435\u0440\u0432\u0438\u0441",
          variant: "primary",
          size: "xs",
          onClick: () => {
            closeModal();
            onOpenWizard();
          }
        })
      );
      const rescanBtnHost = modalCtrl.headerActionsEl.querySelector("#cs-traefik-btn-rescan-host");
      if (rescanBtnHost) {
        const rescanCtrl = cs.ui.renderButton(rescanBtnHost, {
          label: "\u21BB",
          title: "\u041E\u0431\u043D\u043E\u0432\u0438\u0442\u044C \u0433\u0440\u0430\u0444 \u043F\u0440\u0430\u0432\u0438\u043B",
          variant: "secondary",
          size: "xs",
          onClick: async () => {
            rescanCtrl.setLoading?.(true);
            await indexer.scanWorkspace();
            renderContent();
          }
        });
        uiControllers.push(rescanCtrl);
      }
    }
    function attachJumpHandlers() {
      modal.querySelectorAll("[data-file]").forEach((el) => {
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          const file = el.getAttribute("data-file");
          const lineStr = el.getAttribute("data-line");
          const line = lineStr ? parseInt(lineStr, 10) : 1;
          if (file && window.ConfigStudio?.openFile) {
            window.ConfigStudio.openFile(file, { line, highlight: true });
            closeModal();
          }
        });
      });
      modal.querySelectorAll(".cs-traefik-mw-badge").forEach((badge) => {
        badge.addEventListener("click", (e) => {
          e.stopPropagation();
          const mwName = badge.getAttribute("data-mw");
          if (!mwName) return;
          const def = indexer.findDefinition(mwName);
          if (def && window.ConfigStudio?.openFile) {
            window.ConfigStudio.openFile(def.file, { line: def.line, highlight: true });
            closeModal();
          } else {
            const file = badge.getAttribute("data-file");
            const lineStr = badge.getAttribute("data-line");
            if (file && window.ConfigStudio?.openFile) {
              window.ConfigStudio.openFile(file, { line: lineStr ? parseInt(lineStr, 10) : 1, highlight: true });
              closeModal();
            }
          }
        });
      });
    }
    function closeModal() {
      modalCtrl.close();
    }
    renderContent();
  }
  function escapeHtml2(str) {
    if (!str) return "";
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function getBasename(path) {
    if (!path) return "";
    return path.split(/[\\/]/).pop() || path;
  }

  // src/generator.ts
  function generateServiceYaml(config) {
    const routerId = config.enableTls ? `${config.name}-router` : config.name;
    const serviceId = `${config.name}-service`;
    let mwLines = "";
    if (config.middlewares && config.middlewares.length > 0) {
      mwLines = `      middlewares:
` + config.middlewares.map((m) => `        - ${m.replace(/^"|"$/g, "").replace(/@file$/, "")}`).join("\n") + "\n";
    }
    let tlsBlock = "";
    if (config.enableTls) {
      if (config.certResolver) {
        tlsBlock = `      tls:
        certResolver: ${config.certResolver.replace(/^"|"$/g, "")}
`;
      } else {
        tlsBlock = `      tls: {}
`;
      }
    }
    const ep = (config.entryPoint || "websecure").replace(/^"|"$/g, "");
    const yaml = `http:
  routers:
    ${routerId}:
      rule: "Host(\`${config.host}\`)"
      entryPoints:
        - ${ep}
${mwLines}      service: ${serviceId}
${tlsBlock}
  services:
    ${serviceId}:
      loadBalancer:
        servers:
          - url: "${config.targetUrl}"
        passHostHeader: true
`;
    return yaml;
  }
  var MIDDLEWARE_BLUEPRINTS = [
    {
      type: "security-headers",
      title: "Security Headers",
      category: "security",
      description: "HSTS, X-Frame-Options (SAMEORIGIN), nosniff, XSS protection, Referrer-Policy",
      defaultName: "mw-security-headers",
      fields: [
        {
          key: "sslRedirect",
          label: "SSL Redirect",
          type: "boolean",
          defaultValue: true,
          hint: "\u041F\u0440\u0438\u043D\u0443\u0434\u0438\u0442\u0435\u043B\u044C\u043D\u044B\u0439 \u0440\u0435\u0434\u0438\u0440\u0435\u043A\u0442 \u043D\u0430 \u0437\u0430\u0449\u0438\u0449\u0435\u043D\u043D\u044B\u0439 \u043F\u0440\u043E\u0442\u043E\u043A\u043E\u043B"
        },
        {
          key: "customFrameOptionsValue",
          label: "Frame Options",
          type: "text",
          defaultValue: "SAMEORIGIN",
          hint: "\u0417\u0430\u0449\u0438\u0442\u0430 \u043E\u0442 \u043A\u043B\u0438\u043A\u0434\u0436\u0435\u043A\u0438\u043D\u0433\u0430 (SAMEORIGIN, DENY)"
        }
      ],
      generateYaml: (name, params) => {
        const frameOpt = params.customFrameOptionsValue || "SAMEORIGIN";
        const sslRedir = params.sslRedirect !== false;
        return `http:
  middlewares:
    ${name}:
      headers:
        sslRedirect: ${sslRedir}
        stsSeconds: 31536000
        stsIncludeSubdomains: true
        stsPreload: true
        forceSTSHeader: true
        customFrameOptionsValue: "${frameOpt}"
        contentTypeNosniff: true
        browserXssFilter: true
        referrerPolicy: "same-origin"
`;
      }
    },
    {
      type: "rate-limit",
      title: "Rate Limit",
      category: "traffic",
      description: "\u041E\u0433\u0440\u0430\u043D\u0438\u0447\u0435\u043D\u0438\u0435 \u0447\u0430\u0441\u0442\u043E\u0442\u044B \u0437\u0430\u043F\u0440\u043E\u0441\u043E\u0432 \u0434\u043B\u044F \u0437\u0430\u0449\u0438\u0442\u044B \u043E\u0442 DDoS \u0438 \u0431\u0440\u0443\u0442\u0444\u043E\u0440\u0441\u0430",
      defaultName: "mw-rate-limit",
      fields: [
        {
          key: "average",
          label: "\u0421\u0440\u0435\u0434\u043D\u0435\u0435 \u0447\u0438\u0441\u043B\u043E \u0437\u0430\u043F\u0440\u043E\u0441\u043E\u0432 (average)",
          type: "number",
          defaultValue: 100,
          hint: "\u041C\u0430\u043A\u0441\u0438\u043C\u0443\u043C \u0437\u0430\u043F\u0440\u043E\u0441\u043E\u0432 \u0432 \u0435\u0434\u0438\u043D\u0438\u0446\u0443 \u0432\u0440\u0435\u043C\u0435\u043D\u0438"
        },
        {
          key: "burst",
          label: "\u0412\u0441\u043F\u043B\u0435\u0441\u043A (burst)",
          type: "number",
          defaultValue: 50,
          hint: "\u041C\u0430\u043A\u0441\u0438\u043C\u0430\u043B\u044C\u043D\u044B\u0439 \u0440\u0430\u0437\u0440\u0435\u0448\u0435\u043D\u043D\u044B\u0439 \u0440\u0430\u0437\u043C\u0435\u0440 \u043A\u0440\u0430\u0442\u043A\u043E\u0432\u0440\u0435\u043C\u0435\u043D\u043D\u043E\u0433\u043E \u0432\u0441\u043F\u043B\u0435\u0441\u043A\u0430"
        },
        {
          key: "period",
          label: "\u041F\u0435\u0440\u0438\u043E\u0434 (period)",
          type: "text",
          defaultValue: "1s",
          hint: "\u041E\u043A\u043D\u043E \u0437\u0430\u043C\u0435\u0440\u0430 (1s, 1m, 1h)"
        }
      ],
      generateYaml: (name, params) => {
        const avg = Number(params.average) || 100;
        const burst = Number(params.burst) || 50;
        const period = params.period || "1s";
        return `http:
  middlewares:
    ${name}:
      rateLimit:
        average: ${avg}
        burst: ${burst}
        period: "${period}"
`;
      }
    },
    {
      type: "basic-auth",
      title: "Basic Auth (HTTP)",
      category: "security",
      description: "HTTP Basic \u0430\u0432\u0442\u043E\u0440\u0438\u0437\u0430\u0446\u0438\u044F \u043F\u043E \u043B\u043E\u0433\u0438\u043D\u0443 \u0438 \u043F\u0430\u0440\u043E\u043B\u044E (htpasswd / bcrypt)",
      defaultName: "mw-basic-auth",
      fields: [
        {
          key: "users",
          label: "\u041F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u0438 (\u043F\u043E \u0441\u0442\u0440\u043E\u043A\u0430\u043C \u0438\u043B\u0438 \u0447\u0435\u0440\u0435\u0437 \u0437\u0430\u043F\u044F\u0442\u0443\u044E)",
          type: "textarea",
          defaultValue: "admin:$apr1$H6uskkkW$IgXLP6ewTrSuBkTrqE8wj/",
          placeholder: "admin:$apr1$H6uskkkW$IgXLP6ewTrSuBkTrqE8wj/\nuser2:$2y$05$...",
          hint: "\u0421\u0433\u0435\u043D\u0435\u0440\u0438\u0440\u0443\u0439\u0442\u0435 \u0447\u0435\u0440\u0435\u0437 htpasswd -nb user password"
        },
        {
          key: "removeHeader",
          label: "\u0423\u0434\u0430\u043B\u044F\u0442\u044C \u0437\u0430\u0433\u043E\u043B\u043E\u0432\u043E\u043A Authorization \u043F\u0440\u0438 \u043E\u0442\u043F\u0440\u0430\u0432\u043A\u0435 \u0431\u044D\u043A\u0435\u043D\u0434\u0443",
          type: "boolean",
          defaultValue: true
        }
      ],
      generateYaml: (name, params) => {
        const rawUsers = String(params.users || "admin:$apr1$H6uskkkW$IgXLP6ewTrSuBkTrqE8wj/");
        const userList = rawUsers.split(/[\n,]/).map((u) => u.trim()).filter(Boolean);
        const userLines = userList.map((u) => `          - "${u.replace(/"/g, '\\"')}"`).join("\n");
        const removeHdr = params.removeHeader !== false;
        return `http:
  middlewares:
    ${name}:
      basicAuth:
        users:
${userLines}
        removeHeader: ${removeHdr}
`;
      }
    },
    {
      type: "ip-allowlist",
      title: "IP AllowList (Whitelist)",
      category: "security",
      description: "\u041E\u0433\u0440\u0430\u043D\u0438\u0447\u0435\u043D\u0438\u0435 \u0434\u043E\u0441\u0442\u0443\u043F\u0430 \u043A \u0441\u0435\u0440\u0432\u0438\u0441\u0443 \u0441\u043F\u0438\u0441\u043A\u043E\u043C \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0445 IP \u0438\u043B\u0438 CIDR-\u0434\u0438\u0430\u043F\u0430\u0437\u043E\u043D\u043E\u0432",
      defaultName: "mw-local-only",
      fields: [
        {
          key: "sourceRange",
          label: "\u0420\u0430\u0437\u0440\u0435\u0448\u0435\u043D\u043D\u044B\u0435 CIDR \u043F\u043E\u0434\u0441\u0435\u0442\u0438",
          type: "textarea",
          defaultValue: "127.0.0.1/32\n192.168.0.0/16\n10.0.0.0/8",
          placeholder: "127.0.0.1/32\n192.168.1.0/24",
          hint: "\u041F\u043E\u0434\u0441\u0435\u0442\u0438 \u0447\u0435\u0440\u0435\u0437 \u043F\u0435\u0440\u0435\u0432\u043E\u0434 \u0441\u0442\u0440\u043E\u043A\u0438 \u0438\u043B\u0438 \u0437\u0430\u043F\u044F\u0442\u0443\u044E"
        }
      ],
      generateYaml: (name, params) => {
        const rawCidrs = String(params.sourceRange || "127.0.0.1/32\n192.168.0.0/16\n10.0.0.0/8");
        const cidrList = rawCidrs.split(/[\n,]/).map((c) => c.trim()).filter(Boolean);
        const cidrLines = cidrList.map((c) => `          - "${c.replace(/"/g, "")}"`).join("\n");
        return `http:
  middlewares:
    ${name}:
      ipAllowList:
        sourceRange:
${cidrLines}
`;
      }
    },
    {
      type: "redirect-scheme",
      title: "Redirect Scheme (HTTPS)",
      category: "routing",
      description: "\u041F\u043E\u0441\u0442\u043E\u044F\u043D\u043D\u044B\u0439 HTTP 301 \u0440\u0435\u0434\u0438\u0440\u0435\u043A\u0442 \u0432\u0445\u043E\u0434\u044F\u0449\u0435\u0433\u043E \u0442\u0440\u0430\u0444\u0438\u043A\u0430 \u0441 HTTP \u043D\u0430 \u0437\u0430\u0449\u0438\u0449\u0435\u043D\u043D\u044B\u0439 HTTPS",
      defaultName: "mw-redirect-https",
      fields: [
        {
          key: "scheme",
          label: "\u0426\u0435\u043B\u0435\u0432\u0430\u044F \u0441\u0445\u0435\u043C\u0430",
          type: "text",
          defaultValue: "https"
        },
        {
          key: "permanent",
          label: "\u041F\u043E\u0441\u0442\u043E\u044F\u043D\u043D\u044B\u0439 \u0440\u0435\u0434\u0438\u0440\u0435\u043A\u0442 (HTTP 301)",
          type: "boolean",
          defaultValue: true
        }
      ],
      generateYaml: (name, params) => {
        const scheme = params.scheme || "https";
        const permanent = params.permanent !== false;
        return `http:
  middlewares:
    ${name}:
      redirectScheme:
        scheme: "${scheme}"
        permanent: ${permanent}
`;
      }
    },
    {
      type: "compress",
      title: "Compress (Gzip / Deflate)",
      category: "performance",
      description: "\u0421\u0436\u0430\u0442\u0438\u0435 \u043E\u0442\u0432\u0435\u0442\u043E\u0432 \u0432\u0435\u0431-\u0441\u0435\u0440\u0432\u0435\u0440\u0430 \u0434\u043B\u044F \u044D\u043A\u043E\u043D\u043E\u043C\u0438\u0438 \u0442\u0440\u0430\u0444\u0438\u043A\u0430 \u0438 \u0443\u0441\u043A\u043E\u0440\u0435\u043D\u0438\u044F \u0437\u0430\u0433\u0440\u0443\u0437\u043A\u0438 \u043A\u043B\u0438\u0435\u043D\u0442\u043E\u0432",
      defaultName: "mw-compress",
      fields: [
        {
          key: "minResponseBodyBytes",
          label: "\u041C\u0438\u043D. \u0440\u0430\u0437\u043C\u0435\u0440 \u043E\u0442\u0432\u0435\u0442\u0430 \u0434\u043B\u044F \u0441\u0436\u0430\u0442\u0438\u044F (bytes)",
          type: "number",
          defaultValue: 1024
        }
      ],
      generateYaml: (name, params) => {
        const minBytes = Number(params.minResponseBodyBytes) || 1024;
        return `http:
  middlewares:
    ${name}:
      compress:
        minResponseBodyBytes: ${minBytes}
`;
      }
    },
    {
      type: "crowdsec",
      title: "CrowdSec Bouncer",
      category: "security",
      description: "\u0418\u043D\u0442\u0435\u0433\u0440\u0430\u0446\u0438\u044F \u0441 CrowdSec \u0434\u043B\u044F \u043F\u0440\u043E\u0430\u043A\u0442\u0438\u0432\u043D\u043E\u0439 \u0431\u043B\u043E\u043A\u0438\u0440\u043E\u0432\u043A\u0438 IP-\u0430\u0434\u0440\u0435\u0441\u043E\u0432 \u0431\u043E\u0442\u043D\u0435\u0442\u043E\u0432 \u0438 \u0441\u043A\u0430\u043D\u0435\u0440\u043E\u0432",
      defaultName: "mw-crowdsec-bouncer",
      fields: [
        {
          key: "crowdsecMode",
          label: "\u0420\u0435\u0436\u0438\u043C \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 (crowdsecMode)",
          type: "text",
          defaultValue: "live",
          hint: "live \u0438\u043B\u0438 stream"
        },
        {
          key: "updateInterval",
          label: "\u0418\u043D\u0442\u0435\u0440\u0432\u0430\u043B \u043E\u0431\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u044F (updateInterval)",
          type: "text",
          defaultValue: "10s"
        }
      ],
      generateYaml: (name, params) => {
        const mode = params.crowdsecMode || "live";
        const interval = params.updateInterval || "10s";
        return `http:
  middlewares:
    ${name}:
      plugin:
        crowdsecBouncer:
          enabled: true
          crowdsecMode: ${mode}
          updateInterval: "${interval}"
`;
      }
    }
  ];
  function generateMiddlewareYaml(type, name, params = {}) {
    const blueprint = MIDDLEWARE_BLUEPRINTS.find((b) => b.type === type);
    if (!blueprint) {
      throw new Error(`Unknown middleware blueprint recipe type: ${type}`);
    }
    return blueprint.generateYaml(name, params);
  }

  // src/ui/wizardModal.ts
  function openWizardModal(indexer, onCreated, initialMode = "service") {
    const cs = window.ConfigStudio;
    const uiControllers = [];
    const cleanupControllers = () => {
      while (uiControllers.length > 0) uiControllers.pop()?.destroy?.();
    };
    const modalCtrl = cs.ui.renderModal({
      id: "cs-traefik-wizard-overlay",
      title: "\u041C\u0430\u0441\u0442\u0435\u0440 Traefik Dynamic & Blueprints",
      subtitle: "\u041A\u043E\u043D\u0441\u0442\u0440\u0443\u043A\u0442\u043E\u0440 \u0441\u0435\u0440\u0432\u0438\u0441\u043E\u0432 (ser-*.yml) \u0438 \u0440\u0435\u0446\u0435\u043F\u0442\u044B \u0433\u043E\u0442\u043E\u0432\u044B\u0445 \u043F\u0440\u0430\u0432\u0438\u043B (mw-*.yml)",
      size: "xl",
      height: "full",
      allowMaximize: true,
      scrollable: false,
      showFooter: true,
      footerJustify: "end",
      onClose: cleanupControllers
    });
    const modal = modalCtrl.bodyEl;
    modal.className = "flex-1 flex flex-col min-h-0 overflow-hidden";
    const index = indexer.getIndex();
    const availableMiddlewares = index ? Array.from(index.middlewares.values()) : [];
    const rulesDir = index?.rulesDir || "rules";
    let currentMode = initialMode;
    let previewCodeCtrl = null;
    let submitCtrl = null;
    const notifyError = (msg) => {
      if (typeof cs?.ui?.toast === "function") cs.ui.toast(msg, "error");
      else cs?.showNotification?.(msg, "error");
    };
    const serviceState = {
      name: "myservice",
      host: "myservice.example.com",
      targetUrl: "http://127.0.0.1:8080",
      entryPoint: "websecure",
      enableTls: true,
      certResolver: "letsencrypt",
      middlewares: availableMiddlewares.length > 0 ? [availableMiddlewares[0].id] : [],
      rulesSubdir: rulesDir
    };
    let selectedBlueprintType = "security-headers";
    const blueprintParams = {};
    const initialBp = MIDDLEWARE_BLUEPRINTS[0];
    initialBp.fields.forEach((f) => {
      blueprintParams[f.key] = f.defaultValue;
    });
    let blueprintName = initialBp.defaultName;
    function renderModal() {
      cleanupControllers();
      previewCodeCtrl = null;
      submitCtrl = null;
      modal.innerHTML = `
      <div id="cs-wizard-mode-tabs-host" class="px-5 py-2.5 border-b border-base-border bg-base shrink-0"></div>

      <div class="cs-wizard-body flex-1 min-h-0">
        <!-- Left Column: Form -->
        <div class="cs-wizard-form" id="cs-wizard-form-container">
          ${currentMode === "service" ? renderServiceForm() : renderBlueprintForm()}
        </div>

        <!-- Right Column: Live YAML Preview -->
        <div class="cs-wizard-preview flex flex-col min-h-0 p-4">
          <div id="cs-wizard-preview-host" class="flex-1 min-h-0 flex flex-col"></div>
        </div>
      </div>
    `;
      modalCtrl.footerEl.innerHTML = `
      <div class="flex justify-end gap-2 w-full">
        <div id="cs-wizard-cancel-host"></div>
        <div id="cs-wizard-submit-host"></div>
      </div>
    `;
      bindEvents();
      updatePreview();
    }
    function renderServiceForm() {
      return `
      <div class="cs-form-group">
        <div id="cs-wizard-name-host"></div>
        <div class="cs-form-hint">\u0411\u0443\u0434\u0435\u0442 \u0441\u043E\u0437\u0434\u0430\u043D \u0444\u0430\u0439\u043B: <code id="cs-wizard-target-filename">${getTargetServiceFilename(
        serviceState.rulesSubdir,
        serviceState.name
      )}</code></div>
      </div>

      <div class="cs-form-group">
        <div id="cs-wizard-host-host"></div>
      </div>

      <div class="cs-form-group">
        <div id="cs-wizard-url-host"></div>
      </div>

      <div class="cs-form-row">
        <div class="cs-form-group cs-col-6">
          <label class="cs-form-label">EntryPoint</label>
          <div id="cs-wizard-entrypoint-host"></div>
        </div>
        <div class="cs-form-group cs-col-6">
          <div id="cs-wizard-rules-dir-host"></div>
        </div>
      </div>

      <div class="cs-form-group cs-tls-box">
        <div id="cs-wizard-tls-host"></div>
        <div id="cs-wizard-tls-fields" style="${serviceState.enableTls ? "" : "display:none;"}margin-top:8px;">
          <div id="cs-wizard-cert-resolver-host"></div>
        </div>
      </div>

      <!-- Middlewares Checklist -->
      <div class="cs-form-group">
        <label class="cs-form-label">
          \u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C Middlewares
          <span class="cs-label-badge">${availableMiddlewares.length} \u043D\u0430\u0439\u0434\u0435\u043D\u043E</span>
        </label>
        <div class="cs-mw-checkbox-grid">
          ${availableMiddlewares.length > 0 ? availableMiddlewares.map(
        (mw) => `
              <div class="cs-mw-checkbox-card ${serviceState.middlewares.includes(mw.id) ? "selected" : ""}" data-mw-card="${escapeHtml3(mw.id)}">
                <div class="cs-mw-check-host" data-mw-id="${escapeHtml3(mw.id)}"></div>
                <div class="cs-mw-info">
                  <div class="cs-mw-name">${escapeHtml3(mw.id)}</div>
                  <div class="cs-mw-type">${escapeHtml3(mw.summary || mw.type)}</div>
                </div>
              </div>
            `
      ).join("") : `<div class="cs-muted-box">Middlewares \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u044B \u0432 workspace. \u041F\u0435\u0440\u0435\u0439\u0434\u0438\u0442\u0435 \u0432\u043E \u0432\u043A\u043B\u0430\u0434\u043A\u0443 \xAB\u0420\u0435\u0446\u0435\u043F\u0442\u044B Middleware\xBB \u0434\u043B\u044F \u0441\u043E\u0437\u0434\u0430\u043D\u0438\u044F!</div>`}
        </div>
      </div>
    `;
    }
    function renderBlueprintForm() {
      const currentBp = MIDDLEWARE_BLUEPRINTS.find((b) => b.type === selectedBlueprintType) || MIDDLEWARE_BLUEPRINTS[0];
      return `
      <div class="cs-form-group">
        <label class="cs-form-label">\u0412\u044B\u0431\u0435\u0440\u0438\u0442\u0435 \u0433\u043E\u0442\u043E\u0432\u044B\u0439 \u0440\u0435\u0446\u0435\u043F\u0442 Middleware</label>
        <div class="cs-blueprint-selector-grid">
          ${MIDDLEWARE_BLUEPRINTS.map(
        (bp) => `
            <div class="cs-bp-card ${bp.type === selectedBlueprintType ? "selected" : ""}" data-bp-type="${bp.type}">
              <div class="cs-bp-card-title">${escapeHtml3(bp.title)}</div>
              <div class="cs-bp-card-desc">${escapeHtml3(bp.description)}</div>
            </div>
          `
      ).join("")}
        </div>
      </div>

      <div class="cs-form-group" style="margin-top: 6px;">
        <div id="cs-bp-name-host"></div>
        <div class="cs-form-hint">\u0411\u0443\u0434\u0435\u0442 \u0441\u043E\u0437\u0434\u0430\u043D \u0444\u0430\u0439\u043B: <code id="cs-wizard-target-filename">${getTargetMiddlewareFilename(
        serviceState.rulesSubdir,
        blueprintName
      )}</code></div>
      </div>

      <!-- Dynamic Blueprint Fields -->
      <div class="cs-bp-fields-box">
        ${currentBp.fields.map((f) => {
        if (f.type === "boolean") {
          return `
                <div class="cs-form-group">
                  <div class="cs-bp-checkbox-host" data-field-key="${f.key}" data-field-label="${escapeHtml3(f.label)}"></div>
                  ${f.hint ? `<div class="cs-form-hint">${escapeHtml3(f.hint)}</div>` : ""}
                </div>
              `;
        }
        return `
              <div class="cs-form-group">
                <div class="cs-bp-field-host" data-field-key="${f.key}"></div>
                ${f.hint ? `<div class="cs-form-hint">${escapeHtml3(f.hint)}</div>` : ""}
              </div>
            `;
      }).join("")}
      </div>
    `;
    }
    function updatePreview() {
      const targetEl = modal.querySelector("#cs-wizard-target-filename");
      if (currentMode === "service") {
        const yaml = generateServiceYaml(serviceState);
        previewCodeCtrl?.setCode?.(yaml);
        if (targetEl) targetEl.textContent = getTargetServiceFilename(serviceState.rulesSubdir, serviceState.name);
      } else {
        const yaml = generateMiddlewareYaml(selectedBlueprintType, blueprintName, blueprintParams);
        previewCodeCtrl?.setCode?.(yaml);
        if (targetEl) targetEl.textContent = getTargetMiddlewareFilename(serviceState.rulesSubdir, blueprintName);
      }
    }
    function bindEvents() {
      const close = () => modalCtrl.close();
      const modeTabsHost = modal.querySelector("#cs-wizard-mode-tabs-host");
      if (modeTabsHost) {
        uiControllers.push(
          cs.ui.renderPillTabs(modeTabsHost, {
            variant: "filters",
            size: "sm",
            activeId: currentMode,
            items: [
              { id: "service", label: "\u0421\u0435\u0440\u0432\u0438\u0441 (ser-*.yml)" },
              { id: "blueprint", label: "\u0420\u0435\u0446\u0435\u043F\u0442\u044B Middleware (mw-*.yml)" }
            ],
            onChange: (id) => {
              const nextMode = id === "blueprint" ? "blueprint" : "service";
              if (currentMode !== nextMode) {
                currentMode = nextMode;
                renderModal();
              }
            }
          })
        );
      }
      const previewHost = modal.querySelector("#cs-wizard-preview-host");
      if (previewHost) {
        previewCodeCtrl = cs.ui.renderCodeBlock(previewHost, {
          code: "",
          title: currentMode === "service" ? "\u041F\u0440\u0435\u0434\u043F\u0440\u043E\u0441\u043C\u043E\u0442\u0440 YAML (Traefik Service)" : "\u041F\u0440\u0435\u0434\u043F\u0440\u043E\u0441\u043C\u043E\u0442\u0440 YAML (Traefik Middleware)",
          language: "yaml",
          copyable: true,
          maxHeight: "100%",
          className: "flex-1 min-h-0"
        });
        uiControllers.push(previewCodeCtrl);
      }
      uiControllers.push(
        cs.ui.renderButton(modalCtrl.footerEl.querySelector("#cs-wizard-cancel-host"), {
          label: "\u041E\u0442\u043C\u0435\u043D\u0430",
          variant: "secondary",
          size: "sm",
          onClick: close
        })
      );
      if (currentMode === "service") {
        uiControllers.push(
          cs.ui.renderInput(modal.querySelector("#cs-wizard-name-host"), {
            label: "\u0418\u043C\u044F \u0441\u0435\u0440\u0432\u0438\u0441\u0430 (slug)",
            value: serviceState.name,
            placeholder: "jellyfin, vaultwarden, api...",
            onChange: (val) => {
              serviceState.name = val.trim().toLowerCase().replace(/[^a-z0-9\-]/g, "-");
              updatePreview();
            }
          }),
          cs.ui.renderInput(modal.querySelector("#cs-wizard-host-host"), {
            label: "\u0414\u043E\u043C\u0435\u043D / Host",
            value: serviceState.host,
            placeholder: "subdomain.domain.tld",
            onChange: (val) => {
              serviceState.host = val.trim();
              updatePreview();
            }
          }),
          cs.ui.renderInput(modal.querySelector("#cs-wizard-url-host"), {
            label: "\u0411\u044D\u043A\u0435\u043D\u0434 URL (loadBalancer)",
            value: serviceState.targetUrl,
            placeholder: "http://192.168.1.50:8080",
            onChange: (val) => {
              serviceState.targetUrl = val.trim();
              updatePreview();
            }
          }),
          cs.ui.renderInput(modal.querySelector("#cs-wizard-rules-dir-host"), {
            label: "\u041A\u0430\u0442\u0430\u043B\u043E\u0433 \u043F\u0440\u0430\u0432\u0438\u043B",
            value: serviceState.rulesSubdir || "rules",
            onChange: (val) => {
              serviceState.rulesSubdir = val.trim();
              updatePreview();
            }
          }),
          cs.ui.renderInput(modal.querySelector("#cs-wizard-cert-resolver-host"), {
            label: "CertResolver",
            value: serviceState.certResolver,
            placeholder: "letsencrypt",
            onChange: (val) => {
              serviceState.certResolver = val.trim();
              updatePreview();
            }
          })
        );
        const epHost = modal.querySelector("#cs-wizard-entrypoint-host");
        if (epHost) {
          uiControllers.push(
            cs.ui.renderDropdown(epHost, {
              size: "sm",
              value: serviceState.entryPoint,
              options: [
                { value: "websecure", label: "websecure (443 / HTTPS)", badge: "TLS", badgeColor: "green" },
                { value: "web", label: "web (80 / HTTP)", badge: "HTTP", badgeColor: "amber" },
                { value: "traefik", label: "traefik (Dashboard)" }
              ],
              onChange: (val) => {
                serviceState.entryPoint = val || "websecure";
                updatePreview();
              }
            })
          );
        }
        const tlsFields = modal.querySelector("#cs-wizard-tls-fields");
        const tlsHost = modal.querySelector("#cs-wizard-tls-host");
        if (tlsHost) {
          uiControllers.push(
            cs.ui.renderToggle(tlsHost, {
              size: "sm",
              checked: Boolean(serviceState.enableTls),
              label: "\u0412\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438\u0439 TLS \u0441\u0435\u0440\u0442\u0438\u0444\u0438\u043A\u0430\u0442",
              onChange: (checked) => {
                serviceState.enableTls = checked;
                if (tlsFields) tlsFields.style.display = serviceState.enableTls ? "" : "none";
                updatePreview();
              }
            })
          );
        }
        modal.querySelectorAll(".cs-mw-check-host").forEach((host) => {
          const mwId = host.getAttribute("data-mw-id") || "";
          const card = host.closest(".cs-mw-checkbox-card");
          uiControllers.push(
            cs.ui.renderCheckbox(host, {
              size: "sm",
              checked: serviceState.middlewares.includes(mwId),
              onChange: (checked) => {
                if (checked) {
                  if (!serviceState.middlewares.includes(mwId)) serviceState.middlewares.push(mwId);
                  card?.classList.add("selected");
                } else {
                  serviceState.middlewares = serviceState.middlewares.filter((m) => m !== mwId);
                  card?.classList.remove("selected");
                }
                updatePreview();
              }
            })
          );
        });
      } else {
        const bpCards = modal.querySelectorAll("[data-bp-type]");
        bpCards.forEach((card) => {
          card.addEventListener("click", () => {
            const type = card.getAttribute("data-bp-type");
            if (type && type !== selectedBlueprintType) {
              selectedBlueprintType = type;
              const bp = MIDDLEWARE_BLUEPRINTS.find((b) => b.type === type);
              if (bp) {
                blueprintName = bp.defaultName;
                bp.fields.forEach((f) => {
                  blueprintParams[f.key] = f.defaultValue;
                });
              }
              renderModal();
            }
          });
        });
        const bpNameHost = modal.querySelector("#cs-bp-name-host");
        if (bpNameHost) {
          uiControllers.push(
            cs.ui.renderInput(bpNameHost, {
              label: "\u0418\u043C\u044F Middleware",
              value: blueprintName,
              onChange: (val) => {
                blueprintName = val.trim().toLowerCase().replace(/[^a-z0-9\-]/g, "-");
                updatePreview();
              }
            })
          );
        }
        modal.querySelectorAll(".cs-bp-checkbox-host").forEach((host) => {
          const key = host.getAttribute("data-field-key") || "";
          const label = host.getAttribute("data-field-label") || key;
          if (!key) return;
          uiControllers.push(
            cs.ui.renderCheckbox(host, {
              size: "sm",
              checked: Boolean(blueprintParams[key]),
              label,
              onChange: (checked) => {
                blueprintParams[key] = checked;
                updatePreview();
              }
            })
          );
        });
        const currentBp = MIDDLEWARE_BLUEPRINTS.find((b) => b.type === selectedBlueprintType) || MIDDLEWARE_BLUEPRINTS[0];
        modal.querySelectorAll(".cs-bp-field-host").forEach((host) => {
          const key = host.getAttribute("data-field-key");
          const field = currentBp.fields.find((f) => f.key === key);
          if (!key || !field) return;
          const val = blueprintParams[field.key] !== void 0 ? String(blueprintParams[field.key]) : String(field.defaultValue);
          if (field.type === "textarea") {
            uiControllers.push(
              cs.ui.renderTextarea(host, {
                label: field.label,
                value: val,
                rows: 3,
                placeholder: field.placeholder || "",
                onChange: (v) => {
                  blueprintParams[key] = v;
                  updatePreview();
                }
              })
            );
          } else {
            uiControllers.push(
              cs.ui.renderInput(host, {
                label: field.label,
                type: field.type === "number" ? "number" : "text",
                value: val,
                placeholder: field.placeholder || "",
                onChange: (v) => {
                  blueprintParams[key] = v;
                  updatePreview();
                }
              })
            );
          }
        });
      }
      const submitLabel = currentMode === "service" ? "\u0421\u043E\u0437\u0434\u0430\u0442\u044C ser-\u0444\u0430\u0439\u043B \u0438 \u043E\u0442\u043A\u0440\u044B\u0442\u044C" : "\u0421\u043E\u0437\u0434\u0430\u0442\u044C mw-\u0444\u0430\u0439\u043B \u0438 \u043E\u0442\u043A\u0440\u044B\u0442\u044C";
      const submitHost = modalCtrl.footerEl.querySelector("#cs-wizard-submit-host");
      if (submitHost) {
        submitCtrl = cs.ui.renderButton(submitHost, {
          label: submitLabel,
          variant: "primary",
          size: "sm",
          onClick: async () => {
            if (currentMode === "service") {
              if (!serviceState.name) {
                notifyError("\u041F\u043E\u0436\u0430\u043B\u0443\u0439\u0441\u0442\u0430, \u0443\u043A\u0430\u0436\u0438\u0442\u0435 \u0438\u043C\u044F \u0441\u0435\u0440\u0432\u0438\u0441\u0430");
                return;
              }
              submitCtrl?.setLoading?.(true);
              submitCtrl?.setLabel?.("\u0421\u043E\u0437\u0434\u0430\u043D\u0438\u0435...");
              const targetPath = getTargetServiceFilename(serviceState.rulesSubdir, serviceState.name);
              const yamlContent = generateServiceYaml(serviceState);
              try {
                if (cs?.createFile) {
                  await cs.createFile(targetPath, yamlContent);
                  await cs.refreshFiles?.();
                  await indexer.scanWorkspace();
                  cs.showNotification?.(`\u0421\u0435\u0440\u0432\u0438\u0441 '${serviceState.name}' \u0443\u0441\u043F\u0435\u0448\u043D\u043E \u0441\u043E\u0437\u0434\u0430\u043D \u0432 ${targetPath}`, "success");
                } else {
                  await fetch("/api/fs/file", {
                    method: "POST",
                    headers: { "Content-Type": "application/json", "X-ConfigStudio-Web": "1" },
                    body: JSON.stringify({ path: targetPath, content: yamlContent })
                  });
                  await indexer.scanWorkspace();
                  cs?.openFile?.(targetPath, { line: 1, highlight: true });
                }
                close();
                if (onCreated) onCreated(targetPath);
              } catch (err) {
                notifyError(`\u041E\u0448\u0438\u0431\u043A\u0430 \u043F\u0440\u0438 \u0441\u043E\u0437\u0434\u0430\u043D\u0438\u0438 \u0441\u0435\u0440\u0432\u0438\u0441\u0430: ${err.message}`);
                submitCtrl?.setLoading?.(false);
                submitCtrl?.setLabel?.(submitLabel);
              }
            } else {
              if (!blueprintName) {
                notifyError("\u041F\u043E\u0436\u0430\u043B\u0443\u0439\u0441\u0442\u0430, \u0443\u043A\u0430\u0436\u0438\u0442\u0435 \u0438\u043C\u044F middleware");
                return;
              }
              submitCtrl?.setLoading?.(true);
              submitCtrl?.setLabel?.("\u0421\u043E\u0437\u0434\u0430\u043D\u0438\u0435...");
              const targetPath = getTargetMiddlewareFilename(serviceState.rulesSubdir, blueprintName);
              const yamlContent = generateMiddlewareYaml(selectedBlueprintType, blueprintName, blueprintParams);
              try {
                if (cs?.createFile) {
                  await cs.createFile(targetPath, yamlContent);
                  await cs.refreshFiles?.();
                  await indexer.scanWorkspace();
                  cs.showNotification?.(`Middleware '${blueprintName}' \u0443\u0441\u043F\u0435\u0448\u043D\u043E \u0441\u043E\u0437\u0434\u0430\u043D \u0432 ${targetPath}`, "success");
                } else {
                  await fetch("/api/fs/file", {
                    method: "POST",
                    headers: { "Content-Type": "application/json", "X-ConfigStudio-Web": "1" },
                    body: JSON.stringify({ path: targetPath, content: yamlContent })
                  });
                  await indexer.scanWorkspace();
                  cs?.openFile?.(targetPath, { line: 1, highlight: true });
                }
                close();
                if (onCreated) onCreated(targetPath);
              } catch (err) {
                notifyError(`\u041E\u0448\u0438\u0431\u043A\u0430 \u043F\u0440\u0438 \u0441\u043E\u0437\u0434\u0430\u043D\u0438\u0438 middleware: ${err.message}`);
                submitCtrl?.setLoading?.(false);
                submitCtrl?.setLabel?.(submitLabel);
              }
            }
          }
        });
        uiControllers.push(submitCtrl);
      }
    }
    renderModal();
  }
  function getTargetServiceFilename(rulesDir, name) {
    const dir = rulesDir ? rulesDir.replace(/[\\/]$/, "") : "rules";
    const slug = (name || "service").replace(/[^a-z0-9\-]/g, "-");
    return dir ? `${dir}/ser-${slug}.yml` : `ser-${slug}.yml`;
  }
  function getTargetMiddlewareFilename(rulesDir, name) {
    const dir = rulesDir ? rulesDir.replace(/[\\/]$/, "") : "rules";
    let slug = (name || "middleware").replace(/[^a-z0-9\-]/g, "-");
    if (!slug.startsWith("mw-")) {
      slug = `mw-${slug}`;
    }
    return dir ? `${dir}/${slug}.yml` : `${slug}.yml`;
  }
  function escapeHtml3(str) {
    if (!str) return "";
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // src/index.ts
  var StudioFsProvider = class {
    async listFiles() {
      const fileSet = /* @__PURE__ */ new Set();
      try {
        const visited = /* @__PURE__ */ new Set();
        const scanDir = async (dirPath, depth = 0) => {
          if (depth > 4 || visited.has(dirPath)) return;
          visited.add(dirPath);
          const url = dirPath ? `/api/fs/tree?path=${encodeURIComponent(dirPath)}` : "/api/fs/tree";
          const res = await fetch(url, {
            headers: { "X-ConfigStudio-Web": "1" }
          });
          if (!res.ok) return;
          const data = await res.json();
          const items = data.items || [];
          for (const item of items) {
            if (item.isDir) {
              const name = (item.name || "").toLowerCase();
              if (name.startsWith(".") || name === "node_modules" || name === "bin" || name === "dist" || name === "data" || name === "tmp" || name === "coverage") {
                continue;
              }
              await scanDir(item.path || `${dirPath ? dirPath + "/" : ""}${item.name}`, depth + 1);
            } else if (item.path) {
              const lower = item.path.toLowerCase();
              if (lower.endsWith(".yml") || lower.endsWith(".yaml")) {
                fileSet.add(item.path.replace(/\\/g, "/"));
              }
            }
          }
        };
        await scanDir("");
      } catch (e) {
        console.warn("[TraefikPlugin] Tree walk error:", e);
      }
      try {
        const searchRes = await fetch("/api/fs/search?q=.yml", {
          headers: { "X-ConfigStudio-Web": "1" }
        });
        if (searchRes.ok) {
          const data = await searchRes.json();
          for (const item of data.items || []) {
            const p = (item.path || item.name || "").replace(/\\/g, "/");
            const lower = p.toLowerCase();
            if (lower.endsWith(".yml") || lower.endsWith(".yaml")) {
              fileSet.add(p);
            }
          }
        }
      } catch (_) {
      }
      return Array.from(fileSet);
    }
    async readFile(path) {
      const normPath = path.replace(/\\/g, "/");
      try {
        const res = await fetch(`/api/fs/file?path=${encodeURIComponent(normPath)}`, {
          headers: { "X-ConfigStudio-Web": "1" }
        });
        if (res.ok) {
          const data = await res.json();
          return data.content || "";
        }
      } catch (_) {
      }
      if (normPath.includes(":")) {
        try {
          const stripped = normPath.split(":").pop() || normPath;
          const res = await fetch(`/api/fs/file?path=${encodeURIComponent(stripped)}`, {
            headers: { "X-ConfigStudio-Web": "1" }
          });
          if (res.ok) {
            const data = await res.json();
            return data.content || "";
          }
        } catch (_) {
        }
      }
      return "";
    }
    async batchRead(req) {
      const cs = window.ConfigStudio;
      if (cs?.fs?.batchRead) {
        try {
          const res = await cs.fs.batchRead(req);
          if (res && res.files) {
            return res.files;
          }
        } catch (err) {
          console.warn("[TraefikPlugin] ConfigStudio.fs.batchRead error:", err);
        }
      }
      try {
        const res = await fetch("/api/fs/batch-read", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-ConfigStudio-Web": "1"
          },
          body: JSON.stringify(req)
        });
        if (res.ok) {
          const data = await res.json();
          return data.files || {};
        }
      } catch (err) {
        console.warn("[TraefikPlugin] Direct /api/fs/batch-read error:", err);
      }
      return {};
    }
  };
  (function initTraefikPlugin() {
    const cs = window.ConfigStudio;
    if (!cs) {
      console.warn("[TraefikPlugin] ConfigStudio global API not found.");
      return;
    }
    const fs = new StudioFsProvider();
    const indexer = new TraefikWorkspaceIndexer(fs);
    function updateEditorMarkers(editor, monacoInstance) {
      if (!editor || !monacoInstance) return;
      const model = editor.getModel?.();
      if (!model) return;
      const activeFile = cs.getActiveFile?.();
      const filePath = (activeFile?.path || activeFile?.name || "").replace(/\\/g, "/");
      if (!filePath.endsWith(".yml") && !filePath.endsWith(".yaml")) {
        monacoInstance.editor?.setModelMarkers?.(model, "traefik", []);
        return;
      }
      const index = indexer.getIndex();
      if (!index || !index.issues) return;
      const markers = [];
      const fileName = filePath.split("/").pop() || "";
      const fileIssues = index.issues.filter((issue) => {
        const issueFile = issue.file.replace(/\\/g, "/");
        const issueBase = issueFile.split("/").pop() || "";
        return issueFile === filePath || issueFile.endsWith(filePath) || filePath.endsWith(issueFile) || issueBase === fileName;
      });
      fileIssues.forEach((issue) => {
        const line = Math.max(1, Math.min(issue.line, model.getLineCount()));
        const lineContent = model.getLineContent(line);
        const firstNonWs = lineContent.search(/\S/);
        const startCol = firstNonWs >= 0 ? firstNonWs + 1 : 1;
        const endCol = Math.max(startCol + 1, lineContent.length + 1);
        markers.push({
          severity: issue.severity === "error" ? monacoInstance.MarkerSeverity?.Error ?? 8 : monacoInstance.MarkerSeverity?.Warning ?? 4,
          code: issue.code,
          message: `[Traefik Linter] ${issue.code}: ${issue.message}`,
          startLineNumber: line,
          startColumn: startCol,
          endLineNumber: line,
          endColumn: endCol
        });
      });
      monacoInstance.editor?.setModelMarkers?.(model, "traefik", markers);
    }
    indexer.scanWorkspace().then((index) => {
      console.log(
        `[TraefikPlugin] Indexed ${index.routers.size} routers, ${index.middlewares.size} middlewares, ${index.services.size} services, ${index.issues.length} issues.`
      );
      const ed = cs.getEditor?.();
      const m = cs.getMonaco?.();
      if (ed && m) updateEditorMarkers(ed, m);
    });
    cs.onFileSave?.((file) => {
      const ext = (file?.name || file?.path || "").toLowerCase();
      if (ext.endsWith(".yml") || ext.endsWith(".yaml")) {
        indexer.scanWorkspace().then(() => {
          const ed = cs.getEditor?.();
          const m = cs.getMonaco?.();
          if (ed && m) updateEditorMarkers(ed, m);
        });
      }
    });
    cs.onFileOpen?.((file) => {
      const ext = (file?.name || file?.path || "").toLowerCase();
      if (ext.endsWith(".yml") || ext.endsWith(".yaml")) {
        setTimeout(() => {
          const ed = cs.getEditor?.();
          const m = cs.getMonaco?.();
          if (ed && m) updateEditorMarkers(ed, m);
        }, 150);
      }
    });
    const outlineProvider = createTraefikOutlineProvider();
    cs.registerOutlineProvider?.(outlineProvider);
    cs.registerOutlineProvider?.({
      ...outlineProvider,
      language: "yml"
    });
    function hookEditorInstance(editor, monacoInstance) {
      if (!editor || editor.__cs_traefik_hooked) return;
      editor.__cs_traefik_hooked = true;
      editor.onDidChangeModel?.(() => {
        updateEditorMarkers(editor, monacoInstance);
      });
      editor.onMouseDown?.((e) => {
        if (e.event?.detail === 2 || e.event?.ctrlKey || e.event?.metaKey) {
          const pos = e.target?.position;
          if (!pos) return;
          const model = editor.getModel?.();
          if (!model) return;
          const line = model.getLineContent(pos.lineNumber);
          const token = extractTokenAtPosition(line, pos.column);
          if (!token) return;
          const def = indexer.findDefinition(token.cleanRef) || indexer.findDefinition(token.rawToken);
          if (def && cs.openFile) {
            e.event?.preventDefault?.();
            cs.openFile(def.file, { line: def.line, highlight: true });
            cs.showNotification?.(`\u041F\u0435\u0440\u0435\u0445\u043E\u0434 \u043A \u043E\u043F\u0440\u0435\u0434\u0435\u043B\u0435\u043D\u0438\u044E ${token.cleanRef} (${def.file}:${def.line})`, "info");
          }
        }
      });
      editor.addAction?.({
        id: "cs-traefik-goto-definition",
        label: "Traefik: \u041F\u0435\u0440\u0435\u0439\u0442\u0438 \u043A \u043E\u043F\u0440\u0435\u0434\u0435\u043B\u0435\u043D\u0438\u044E",
        keybindings: monacoInstance?.KeyMod?.CtrlCmd ? [monacoInstance.KeyMod.CtrlCmd | 123, 123] : [123],
        contextMenuGroupId: "navigation",
        contextMenuOrder: 1.5,
        run: (ed) => {
          const pos = ed.getPosition?.();
          if (!pos) return;
          const model = ed.getModel?.();
          if (!model) return;
          const line = model.getLineContent(pos.lineNumber);
          const token = extractTokenAtPosition(line, pos.column);
          if (!token) return;
          const def = indexer.findDefinition(token.cleanRef) || indexer.findDefinition(token.rawToken);
          if (def && cs.openFile) {
            cs.openFile(def.file, { line: def.line, highlight: true });
            cs.showNotification?.(`\u041F\u0435\u0440\u0435\u0445\u043E\u0434 \u043A ${token.cleanRef} \u0432 ${def.file}:${def.line}`, "info");
          } else {
            cs.showNotification?.(`\u041E\u043F\u0440\u0435\u0434\u0435\u043B\u0435\u043D\u0438\u0435 \u0434\u043B\u044F '${token.cleanRef}' \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u043E`, "error");
          }
        }
      });
    }
    const monaco = cs.getMonaco?.();
    if (monaco) {
      setupMonacoTraefik(monaco, indexer);
      const initialEditor = cs.getEditor?.();
      if (initialEditor) hookEditorInstance(initialEditor, monaco);
    } else {
      const checkMonaco = setInterval(() => {
        const m = cs.getMonaco?.();
        if (m) {
          setupMonacoTraefik(m, indexer);
          const ed = cs.getEditor?.();
          if (ed) hookEditorInstance(ed, m);
          clearInterval(checkMonaco);
        }
      }, 500);
      setTimeout(() => clearInterval(checkMonaco), 1e4);
    }
    const syncEditor = () => {
      const ed = cs.getEditor?.();
      const m = cs.getMonaco?.();
      if (ed && m) {
        hookEditorInstance(ed, m);
        updateEditorMarkers(ed, m);
      }
    };
    cs.onFileOpen?.(syncEditor);
    cs.onFileSave?.(syncEditor);
    syncEditor();
    cs.registerToolbarButton?.({
      id: "cs-btn-traefik-matrix",
      pluginId: "traefik",
      label: "Traefik Matrix",
      title: "\u041E\u0442\u043A\u0440\u044B\u0442\u044C \u041C\u0430\u0442\u0440\u0438\u0446\u0443 \u043F\u0440\u0430\u0432\u0438\u043B \u0438 \u0441\u0435\u0440\u0432\u0438\u0441\u043E\u0432 Traefik",
      icon: "network",
      onClick: () => {
        openMatrixModal(
          indexer,
          () => openWizardModal(indexer),
          () => openDoctorModal(indexer, () => openMatrixModal(indexer, () => openWizardModal(indexer)))
        );
      }
    });
    cs.registerToolbarButton?.({
      id: "cs-btn-traefik-doctor",
      pluginId: "traefik",
      label: "Traefik Doctor",
      title: "\u0417\u0430\u043F\u0443\u0441\u0442\u0438\u0442\u044C \u0434\u0438\u0430\u0433\u043D\u043E\u0441\u0442\u0438\u043A\u0443 Traefik Doctor (\u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0439 \u0430\u0443\u0434\u0438\u0442 \u0438 Traefik API)",
      icon: "check-circle",
      onClick: () => {
        openDoctorModal(
          indexer,
          () => openMatrixModal(
            indexer,
            () => openWizardModal(indexer),
            () => openDoctorModal(indexer)
          )
        );
      }
    });
    cs.registerToolbarButton?.({
      id: "cs-btn-traefik-dashboard",
      pluginId: "traefik",
      label: "Dashboard",
      title: "\u041E\u0442\u043A\u0440\u044B\u0442\u044C Web UI Traefik Dashboard \u0432 \u043D\u043E\u0432\u043E\u0439 \u0432\u043A\u043B\u0430\u0434\u043A\u0435",
      icon: "terminal",
      onClick: () => {
        const apiUrl = localStorage.getItem("cs_traefik_api_url") || "http://localhost:8080";
        const dashboardUrl = `${apiUrl.replace(/\/+$/, "")}/dashboard/`;
        window.open(dashboardUrl, "_blank");
      }
    });
    cs.registerContextMenu?.({
      id: "cs-ctx-traefik-matrix",
      label: "Traefik: \u041C\u0430\u0442\u0440\u0438\u0446\u0430 \u043F\u0440\u0430\u0432\u0438\u043B",
      icon: "network",
      group: "tools",
      order: 40,
      fileMatches: [".yml", ".yaml"],
      targetType: "any",
      onClick: () => {
        openMatrixModal(
          indexer,
          () => openWizardModal(indexer),
          () => openDoctorModal(indexer)
        );
      }
    });
    cs.registerContextMenu?.({
      id: "cs-ctx-traefik-doctor",
      label: "Traefik: Doctor (\u0414\u0438\u0430\u0433\u043D\u043E\u0441\u0442\u0438\u043A\u0430)",
      icon: "check-circle",
      group: "tools",
      order: 41,
      fileMatches: [".yml", ".yaml"],
      targetType: "any",
      onClick: () => {
        openDoctorModal(
          indexer,
          () => openMatrixModal(
            indexer,
            () => openWizardModal(indexer),
            () => openDoctorModal(indexer)
          )
        );
      }
    });
    cs.registerContextMenu?.({
      id: "cs-ctx-traefik-wizard",
      label: "Traefik: \u041D\u043E\u0432\u044B\u0439 \u0441\u0435\u0440\u0432\u0438\u0441 / \u0420\u0435\u0446\u0435\u043F\u0442",
      icon: "plus",
      group: "edit",
      order: 42,
      fileMatches: [".yml", ".yaml"],
      targetType: "any",
      onClick: () => {
        openWizardModal(indexer);
      }
    });
    cs.registerContextMenu?.({
      id: "cs-ctx-traefik-dashboard",
      label: "Traefik: \u041E\u0442\u043A\u0440\u044B\u0442\u044C Dashboard",
      icon: "terminal",
      group: "view",
      order: 43,
      fileMatches: [".yml", ".yaml"],
      targetType: "any",
      onClick: () => {
        const apiUrl = localStorage.getItem("cs_traefik_api_url") || "http://localhost:8080";
        const dashboardUrl = `${apiUrl.replace(/\/+$/, "")}/dashboard/`;
        window.open(dashboardUrl, "_blank");
      }
    });
    if (cs.services?.register) {
      cs.services.register(
        "traefik-manager",
        {
          getIndex: () => indexer.getIndex(),
          scanWorkspace: () => indexer.scanWorkspace(),
          findDefinition: (ref) => indexer.findDefinition(ref),
          openMatrix: () => openMatrixModal(
            indexer,
            () => openWizardModal(indexer),
            () => openDoctorModal(indexer)
          ),
          openWizard: (mode) => openWizardModal(indexer, void 0, mode || "service"),
          openDoctor: () => openDoctorModal(
            indexer,
            () => openMatrixModal(
              indexer,
              () => openWizardModal(indexer),
              () => openDoctorModal(indexer)
            )
          ),
          openDashboard: (customUrl) => {
            const apiUrl = customUrl || localStorage.getItem("cs_traefik_api_url") || "http://localhost:8080";
            const dashboardUrl = `${apiUrl.replace(/\/+$/, "")}/dashboard/`;
            window.open(dashboardUrl, "_blank");
          }
        },
        "traefik"
      );
    }
    console.log("[TraefikPlugin] Traefik Dynamic Configuration Plugin initialized successfully.");
  })();
})();

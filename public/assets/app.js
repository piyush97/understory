(function () {
  "use strict";

  document.documentElement.classList.add("js");

  var STORAGE_KEY = "understory:bookmarks:v1";

  function readBookmarks() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(isRecord) : [];
    } catch (error) {
      return [];
    }
  }

  function isRecord(value) {
    return (
      value &&
      typeof value === "object" &&
      typeof value.slug === "string" &&
      typeof value.headline === "string"
    );
  }

  function writeBookmarks(records) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
      return true;
    } catch (error) {
      return false;
    }
  }

  function isSaved(slug) {
    return readBookmarks().some(function (record) {
      return record.slug === slug;
    });
  }

  function addBookmark(record) {
    var records = readBookmarks().filter(function (item) {
      return item.slug !== record.slug;
    });
    records.unshift(Object.assign({}, record, { savedAt: Date.now() }));
    return writeBookmarks(records);
  }

  function removeBookmark(slug) {
    return writeBookmarks(
      readBookmarks().filter(function (record) {
        return record.slug !== slug;
      }),
    );
  }

  function setButtonState(button, saved) {
    button.setAttribute("aria-pressed", saved ? "true" : "false");
    button.classList.toggle("is-saved", saved);
    var label = button.querySelector(".save-button__label");
    if (label) label.textContent = saved ? "Saved" : "Save";
  }

  function reportBookmarkWrite(success, action) {
    var status = document.getElementById("bookmark-status");
    if (status) {
      status.textContent = success
        ? ""
        : "Could not " + action + " in this browser. Storage may be full or blocked.";
    }
    return success;
  }

  function refreshButtons() {
    var buttons = document.querySelectorAll(".save-button[data-bookmark]");
    Array.prototype.forEach.call(buttons, function (button) {
      var record;
      try {
        record = JSON.parse(button.getAttribute("data-bookmark") || "");
      } catch (error) {
        return;
      }
      setButtonState(button, isSaved(record.slug));
    });
  }

  function bindSaveButtons() {
    var buttons = document.querySelectorAll(".save-button[data-bookmark]");
    Array.prototype.forEach.call(buttons, function (button) {
      if (button.getAttribute("data-bound") === "true") return;
      button.setAttribute("data-bound", "true");
      button.addEventListener("click", function () {
        var record;
        try {
          record = JSON.parse(button.getAttribute("data-bookmark") || "");
        } catch (error) {
          return;
        }
        var saved = isSaved(record.slug);
        var success = saved ? removeBookmark(record.slug) : addBookmark(record);
        reportBookmarkWrite(success, saved ? "remove this bookmark" : "save this sheet");
        refreshButtons();
        if (success) renderBookmarksPage();
      });
    });
  }

  function formatDate(value) {
    if (!value) return "";
    try {
      return new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      }).format(new Date(value));
    } catch (error) {
      return "";
    }
  }

  function renderBookmarksPage() {
    var root = document.querySelector("[data-bookmarks-page]");
    if (!root) return;

    var list = root.querySelector("[data-bookmarks-list]");
    var empty = root.querySelector("[data-bookmarks-empty]");
    var count = root.querySelector("[data-bookmarks-count]");
    var template = document.getElementById("bookmark-template");
    if (!list || !template) return;

    var records = readBookmarks().sort(function (a, b) {
      return (b.savedAt || 0) - (a.savedAt || 0);
    });

    list.replaceChildren();
    if (records.length === 0) {
      if (empty) empty.hidden = false;
      if (count) count.hidden = true;
      return;
    }

    if (empty) empty.hidden = true;
    if (count) {
      count.hidden = false;
      count.textContent =
        String(records.length) + (records.length === 1 ? " saved sheet" : " saved sheets");
    }

    records.forEach(function (record, index) {
      var node = template.content.firstElementChild.cloneNode(true);
      var rank = node.querySelector("[data-rank]");
      var topic = node.querySelector("[data-topic]");
      var source = node.querySelector("[data-source]");
      var link = node.querySelector("[data-link]");
      var original = node.querySelector("[data-original]");
      var date = node.querySelector("[data-date]");
      var reading = node.querySelector("[data-reading]");
      var remove = node.querySelector("[data-remove]");

      if (rank) rank.textContent = String(index + 1).padStart(2, "0");
      if (topic) topic.textContent = record.topicLabel || "Engineering";
      if (source) source.textContent = record.sourceName || "Source";
      if (link) {
        link.textContent = record.headline;
        link.setAttribute("href", "/articles/" + encodeURIComponent(record.slug));
      }
      if (original) original.textContent = record.originalTitle || "";
      if (date) date.textContent = formatDate(record.publishedAt);
      if (reading) {
        reading.textContent = record.readingMinutes
          ? String(record.readingMinutes) + " min read"
          : "Explainer";
      }
      if (remove) {
        remove.setAttribute("aria-label", "Remove bookmark for " + record.headline);
        remove.addEventListener("click", function () {
          if (!reportBookmarkWrite(removeBookmark(record.slug), "remove this bookmark")) return;
          renderBookmarksPage();
          refreshButtons();
        });
      }

      list.appendChild(node);
    });
  }

  function bindCopyButtons() {
    var buttons = document.querySelectorAll("[data-copy-link]");
    Array.prototype.forEach.call(buttons, function (button) {
      button.addEventListener("click", function () {
        var original = button.innerHTML;
        var url = window.location.href;
        var done = function () {
          button.textContent = "Copied";
          window.setTimeout(function () {
            button.innerHTML = original;
          }, 1800);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).then(done).catch(function () {
            fallbackCopy(url, done);
          });
        } else {
          fallbackCopy(url, done);
        }
      });
    });
  }

  function fallbackCopy(text, done) {
    var input = document.createElement("textarea");
    input.value = text;
    input.setAttribute("readonly", "");
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.appendChild(input);
    input.select();
    try {
      document.execCommand("copy");
      done();
    } catch (error) {
      /* clipboard access is optional */
    }
    document.body.removeChild(input);
  }

  function readingProgress() {
    var article = document.querySelector(".article-main");
    if (!article) return;

    var bar = document.createElement("div");
    bar.className = "reading-progress";
    bar.setAttribute("aria-hidden", "true");
    document.body.appendChild(bar);

    var frame = 0;
    function update() {
      frame = 0;
      var rect = article.getBoundingClientRect();
      var scrollable = article.offsetHeight - window.innerHeight;
      var travelled = Math.max(0, -rect.top);
      var ratio = scrollable > 0 ? Math.min(1, travelled / scrollable) : 0;
      bar.style.transform = "scaleX(" + ratio + ")";
    }
    function schedule() {
      if (frame) return;
      frame = window.requestAnimationFrame(update);
    }

    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    update();
  }

  function bindDiagramExpand() {
    var buttons = document.querySelectorAll("[data-diagram-expand]");
    if (!buttons.length || typeof HTMLDialogElement === "undefined") return;

    var dialog = document.createElement("dialog");
    dialog.className = "diagram-dialog";
    dialog.innerHTML =
      '<div class="diagram-dialog__head">' +
      '<span class="diagram-dialog__title" data-dialog-title></span>' +
      '<button type="button" class="button button--quiet" data-dialog-close>Close</button>' +
      "</div>" +
      '<div class="diagram-dialog__body" data-dialog-body></div>' +
      '<p class="diagram-dialog__desc" data-dialog-desc></p>';
    document.body.appendChild(dialog);

    var titleEl = dialog.querySelector("[data-dialog-title]");
    var bodyEl = dialog.querySelector("[data-dialog-body]");
    var descEl = dialog.querySelector("[data-dialog-desc]");
    var closeBtn = dialog.querySelector("[data-dialog-close]");

    closeBtn.addEventListener("click", function () {
      dialog.close();
    });
    dialog.addEventListener("click", function (event) {
      if (event.target === dialog) dialog.close();
    });

    Array.prototype.forEach.call(buttons, function (button) {
      button.addEventListener("click", function () {
        var plate = button.closest(".diagram-plate");
        if (!plate) return;
        var svg = plate.querySelector(".diagram-svg");
        var captionTitle = plate.querySelector(".diagram-caption__title");
        var captionBody = plate.querySelector(".diagram-caption__body");
        if (!svg) return;
        titleEl.textContent = captionTitle ? captionTitle.textContent : "Diagram";
        descEl.textContent = captionBody ? captionBody.textContent : "";
        bodyEl.replaceChildren(svg.cloneNode(true));
        if (typeof dialog.showModal === "function") dialog.showModal();
      });
    });
  }

  function bindSearchShortcut() {
    document.addEventListener("keydown", function (event) {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
      var target = event.target;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      var input = document.getElementById("search-q");
      if (input) {
        event.preventDefault();
        input.focus();
        input.select();
      } else {
        event.preventDefault();
        window.location.href = "/search";
      }
    });
  }

  function initTheme() {
    var THEME_KEY = "understory:theme:v1";
    var stored = null;
    try {
      if (window.localStorage && typeof window.localStorage.getItem === "function") {
        stored = window.localStorage.getItem(THEME_KEY);
      }
    } catch (error) {
      stored = null;
    }

    function systemPrefersDark() {
      return (
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches
      );
    }

    function effectiveTheme() {
      var explicit = document.documentElement.dataset ? document.documentElement.dataset.theme : "";
      if (explicit === "light" || explicit === "dark") return explicit;
      return systemPrefersDark() ? "dark" : "light";
    }

    if ((stored === "light" || stored === "dark") && document.documentElement.dataset) {
      document.documentElement.dataset.theme = stored;
    }

    var button = document.querySelector("[data-theme-toggle]");
    if (!button) return;

    function syncButton() {
      var dark = effectiveTheme() === "dark";
      button.textContent = dark ? "Light" : "Dark";
      button.setAttribute("aria-pressed", dark ? "true" : "false");
    }

    syncButton();
    button.addEventListener("click", function () {
      var next = effectiveTheme() === "dark" ? "light" : "dark";
      if (document.documentElement.dataset) {
        document.documentElement.dataset.theme = next;
      }
      try {
        if (window.localStorage && typeof window.localStorage.setItem === "function") {
          window.localStorage.setItem(THEME_KEY, next);
        }
      } catch (error) {
        /* storage may be blocked */
      }
      syncButton();
    });
  }

  function bindCitationPopovers() {
    var links = document.querySelectorAll(".cite__link[data-cite-id]");
    if (!links.length || !document.body) return;

    var activePopover = null;
    var activeTrigger = null;

    function closePopover(restoreFocus) {
      if (activePopover && activePopover.parentNode) {
        activePopover.parentNode.removeChild(activePopover);
      }
      var trigger = activeTrigger;
      activePopover = null;
      activeTrigger = null;
      if (restoreFocus && trigger && typeof trigger.focus === "function") {
        trigger.focus();
      }
    }

    function openPopover(link) {
      var id = link.getAttribute("data-cite-id") || "";
      var label = link.getAttribute("data-cite-label") || "";
      var url = link.getAttribute("data-cite-url") || "";
      var note = link.getAttribute("data-cite-note") || "";
      var path = link.getAttribute("data-cite-path") || "";
      if (!label) return false;

      var popover = document.createElement("div");
      popover.className = "cite-popover";
      popover.setAttribute("role", "dialog");
      popover.setAttribute("aria-label", "Source citation " + id);

      var head = document.createElement("div");
      head.className = "cite-popover__head";
      var idEl = document.createElement("span");
      idEl.className = "cite-popover__id";
      idEl.textContent = id.toUpperCase();
      var closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "cite-popover__close";
      closeBtn.setAttribute("aria-label", "Close citation");
      closeBtn.textContent = "\u00d7";
      closeBtn.addEventListener("click", function () {
        closePopover(true);
      });
      head.appendChild(idEl);
      head.appendChild(closeBtn);
      popover.appendChild(head);

      var labelEl = document.createElement("p");
      labelEl.className = "cite-popover__label";
      labelEl.textContent = label;
      popover.appendChild(labelEl);

      if (path) {
        var pathEl = document.createElement("p");
        pathEl.className = "cite-popover__path mono";
        pathEl.textContent = "Section: " + path;
        popover.appendChild(pathEl);
      }

      if (note) {
        var noteEl = document.createElement("p");
        noteEl.className = "cite-popover__note";
        noteEl.textContent = note;
        popover.appendChild(noteEl);
      }

      var actions = document.createElement("div");
      actions.className = "cite-popover__actions";
      if (/^https?:\/\//i.test(url)) {
        var ext = document.createElement("a");
        ext.className = "text-link";
        ext.href = url;
        ext.target = "_blank";
        ext.rel = "noopener";
        ext.textContent = "Open source \u2197";
        actions.appendChild(ext);
      }
      var jump = document.createElement("a");
      jump.className = "text-link";
      jump.href = link.getAttribute("href") || "#sources";
      jump.textContent = "Jump to Sources \u2193";
      jump.addEventListener("click", function () {
        closePopover(false);
      });
      actions.appendChild(jump);
      popover.appendChild(actions);

      document.body.appendChild(popover);
      activePopover = popover;
      activeTrigger = link;

      if (typeof link.getBoundingClientRect === "function") {
        var rect = link.getBoundingClientRect();
        var scrollY = typeof window.scrollY === "number" ? window.scrollY : 0;
        var scrollX = typeof window.scrollX === "number" ? window.scrollX : 0;
        var vw = typeof window.innerWidth === "number" ? window.innerWidth : 1024;
        var left = Math.max(12, Math.min(rect.left + scrollX, vw - 336));
        popover.style.top = String(rect.bottom + scrollY + 6) + "px";
        popover.style.left = String(left) + "px";
      }
      return true;
    }

    Array.prototype.forEach.call(links, function (link) {
      link.addEventListener("click", function (event) {
        if (!link.getAttribute("data-cite-label")) return;
        event.preventDefault();
        if (activeTrigger === link) {
          closePopover(false);
          return;
        }
        closePopover(false);
        openPopover(link);
      });
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && activePopover) {
        closePopover(true);
      }
    });

    document.addEventListener("click", function (event) {
      if (!activePopover) return;
      if (activePopover.contains(event.target) || (activeTrigger && activeTrigger.contains(event.target))) {
        return;
      }
      closePopover(false);
    });
  }

  function bindCodeCopy() {
    var buttons = document.querySelectorAll("[data-copy-code]");
    Array.prototype.forEach.call(buttons, function (button) {
      button.addEventListener("click", function () {
        var block = button.closest(".code-block");
        var codeEl = block ? block.querySelector("pre code") : null;
        if (!codeEl) return;
        var text = codeEl.textContent || "";
        var done = function () {
          button.textContent = "Copied";
          if (typeof window.setTimeout === "function") {
            window.setTimeout(function () {
              button.textContent = "Copy";
            }, 1800);
          }
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done).catch(function () {
            fallbackCopy(text, done);
          });
        } else {
          fallbackCopy(text, done);
        }
      });
    });
  }

  function bindTocSpy() {
    if (typeof IntersectionObserver !== "function") return;
    var links = document.querySelectorAll('.contents-rail .contents-list a[href^="#"]');
    if (!links.length) return;

    var linkById = Object.create(null);
    var targets = [];
    Array.prototype.forEach.call(links, function (link) {
      var href = link.getAttribute("href") || "";
      var id = href.slice(1);
      var target = id ? document.getElementById(id) : null;
      if (target) {
        linkById[id] = link;
        targets.push(target);
      }
    });
    if (!targets.length) return;

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          var activeLink = linkById[entry.target.id];
          if (!activeLink) return;
          Array.prototype.forEach.call(links, function (item) {
            item.classList.remove("is-active");
            item.removeAttribute("aria-current");
          });
          activeLink.classList.add("is-active");
          activeLink.setAttribute("aria-current", "location");
        });
      },
      { rootMargin: "-15% 0px -70% 0px" },
    );

    targets.forEach(function (target) {
      observer.observe(target);
    });
  }

  function bindBookmarkExportImport() {
    var exportBtn = document.querySelector("[data-bookmarks-export]");
    var importInput = document.querySelector("[data-bookmarks-import]");

    function setStatus(message) {
      var status = document.getElementById("bookmark-status");
      if (status) status.textContent = message;
    }

    if (exportBtn) {
      exportBtn.addEventListener("click", function () {
        if (
          typeof Blob === "undefined" ||
          typeof URL === "undefined" ||
          typeof URL.createObjectURL !== "function"
        ) {
          return;
        }
        var data = JSON.stringify(readBookmarks(), null, 2);
        var blob = new Blob([data], { type: "application/json" });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = "understory-bookmarks.json";
        if (document.body) document.body.appendChild(a);
        a.click();
        if (a.parentNode) a.parentNode.removeChild(a);
        if (typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(url);
        }
      });
    }

    if (importInput) {
      importInput.addEventListener("change", function () {
        var file = importInput.files && importInput.files[0];
        if (!file || typeof FileReader !== "function") return;
        var reader = new FileReader();
        reader.onload = function () {
          try {
            var parsed = JSON.parse(String(reader.result || ""));
            if (!Array.isArray(parsed)) throw new Error("not array");
            var valid = parsed.filter(isRecord);
            var existing = readBookmarks();
            var bySlug = Object.create(null);
            var merged = [];
            valid.forEach(function (item) {
              if (bySlug[item.slug]) return;
              bySlug[item.slug] = true;
              merged.push(item);
            });
            existing.forEach(function (item) {
              if (bySlug[item.slug]) return;
              bySlug[item.slug] = true;
              merged.push(item);
            });
            if (writeBookmarks(merged)) {
              renderBookmarksPage();
              refreshButtons();
              setStatus("Imported " + String(valid.length) + (valid.length === 1 ? " bookmark." : " bookmarks."));
            } else {
              setStatus("Could not import bookmarks. Storage may be full or blocked.");
            }
          } catch (error) {
            setStatus("Could not import bookmarks: invalid JSON file.");
          }
          importInput.value = "";
        };
        reader.readAsText(file);
      });
    }
  }

  function init() {
    initTheme();
    bindSaveButtons();
    refreshButtons();
    bindCopyButtons();
    renderBookmarksPage();
    readingProgress();
    bindDiagramExpand();
    bindSearchShortcut();
    bindCitationPopovers();
    bindCodeCopy();
    bindTocSpy();
    bindBookmarkExportImport();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

/**
 * MAIN world — bilhete Bolsa/BetBra (todos os frames).
 * Odd ≠ valor de responsabilidade: nunca tratar 10/20/100 de stake como odd.
 */
(() => {
  function norm(raw) {
    const s = String(raw ?? "")
      .replace(/[^\d.,]/g, "")
      .replace(",", ".");
    if (!s) return "";
    const n = Number(s);
    if (!Number.isFinite(n) || n < 0) return "";
    return String(n);
  }

  function pierceAll(sel, root = document) {
    const out = [];
    const visit = (node) => {
      if (!node) return;
      try {
        if (node.querySelectorAll) out.push(...node.querySelectorAll(sel));
      } catch {}
      try {
        const all = node.querySelectorAll ? node.querySelectorAll("*") : [];
        for (const el of all) {
          if (el.shadowRoot) visit(el.shadowRoot);
        }
      } catch {}
    };
    visit(root);
    return out;
  }

  function allInputs() {
    return pierceAll(
      'input[data-slot="input"], input[inputmode="decimal"], input[type="text"], input[type="number"], input',
    ).filter((el) => {
      if (!el || el.disabled) return false;
      const t = (el.type || "text").toLowerCase();
      return !["hidden", "checkbox", "radio", "button", "submit", "file", "password"].includes(t);
    });
  }

  function textOf(el) {
    return ((el && (el.innerText || el.textContent)) || "").replace(/\s+/g, " ").trim();
  }

  function nearText(el) {
    const box = el.closest("div, label, section, form, li, td, article") || el.parentElement;
    return textOf(box);
  }

  function inBetslip(el) {
    let p = el;
    for (let i = 0; i < 16 && p; i++) {
      const t = textOf(p);
      if (/contra\s*\(\s*lay\s*\)/i.test(t)) return true;
      if (/\bodd\b/i.test(t) && /\bstake\b/i.test(t)) return true;
      if (/coloc(ar)?\s*\d*\s*aposta/i.test(t) && /\bodd\b/i.test(t)) return true;
      p = p.parentElement;
    }
    return false;
  }

  function classify(el) {
    const cls = String(el.className || "");
    const near = nearText(el);
    if (/responsab|liability/i.test(near) && !/\bodd\b/i.test(near.split(/responsab|liability/i)[0]?.slice(-12) || "")) {
      // se o bloco tem Odd + Stake + Responsabilidade, prioriza label local
    }
    if (/(^|[^a-z])odd([^a-z]|$)|cota/i.test(near) && /w-16|rounded-l|border-r-0/i.test(cls)) return "odd";
    if (/responsab|liability/i.test(near)) return "liability";
    if (/\bodd\b|\bcota\b/i.test(near) && !/stake|responsab/i.test(near)) return "odd";
    if (/\bstake\b/i.test(near) && !/responsab/i.test(near)) return "stake";
    if (/max-w-20|md:max-w-full/i.test(cls)) return "liability";
    if (/w-full/i.test(cls) && /min-w-10/i.test(cls) && !/w-16/i.test(cls)) return "liability";
    if (/w-16|rounded-l|border-r-0/i.test(cls)) return "odd";
    return "";
  }

  /** Atalhos de valor — nunca são odd. */
  function isQuickAmount(n) {
    return n === 10 || n === 20 || n === 50 || n === 100 || n === 200 || n === 500;
  }

  function looksLikeOdd(n) {
    if (!Number.isFinite(n) || n < 1.01 || n >= 1000) return false;
    // 10/20/100 sozinhos sem decimais costumam ser stake, não odd do placar
    if (isQuickAmount(n) && Number.isInteger(n)) return false;
    return true;
  }

  function setVal(input, value) {
    const str = String(value);
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    const prev = input.value;
    input.focus();
    try {
      input.select();
    } catch {}
    try {
      if (input._valueTracker) input._valueTracker.setValue(prev);
    } catch {}
    if (desc && desc.set) desc.set.call(input, str);
    else input.value = str;
    try {
      input.setAttribute("value", str);
    } catch {}
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    try {
      input.dispatchEvent(new InputEvent("input", { bubbles: true, data: str, inputType: "insertText" }));
    } catch {}
    return true;
  }

  function clickQuickAmount(amt) {
    const want = String(amt);
    const nodes = pierceAll("button, [role='button'], a, div, span, p");
    for (const n of nodes) {
      const t = textOf(n);
      if (t !== want && t !== "R$" + want && t !== "R$ " + want) continue;
      if (t.length > 6) continue;
      if (!inBetslip(n)) {
        let p = n.parentElement;
        let okNear = false;
        for (let i = 0; i < 6 && p; i++) {
          if (/responsab|stake|contra|odd/i.test(textOf(p))) {
            okNear = true;
            break;
          }
          p = p.parentElement;
        }
        if (!okNear) continue;
      }
      try {
        n.click();
        return true;
      } catch {}
      try {
        n.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
        return true;
      } catch {}
    }
    return false;
  }

  function pickOddInput(inputs) {
    let odd = inputs.find((el) => classify(el) === "odd") || null;
    if (odd) {
      const n = Number(norm(odd.value));
      // se alguém gravou 100 no campo odd por engano, ignora
      if (n && !looksLikeOdd(n) && isQuickAmount(n)) {
        /* ainda é o campo odd — valor errado */
      }
      return odd;
    }
    // só aceita valor que parece odd real (não 10/20/100 inteiros)
    return (
      inputs.find((el) => {
        if (classify(el) === "liability" || classify(el) === "stake") return false;
        const n = Number(norm(el.value));
        return looksLikeOdd(n);
      }) || null
    );
  }

  function read() {
    let inputs = allInputs().filter(
      (el) =>
        el.getAttribute("data-slot") === "input" ||
        el.inputMode === "decimal" ||
        /w-16|max-w-20|min-w-10/i.test(String(el.className || "")),
    );
    const slip = inputs.filter(inBetslip);
    if (slip.length) inputs = slip;

    inputs.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return ra.top - rb.top || ra.left - rb.left;
    });

    const odd = pickOddInput(inputs);
    let stake = inputs.find((el) => classify(el) === "stake") || null;
    let liability = inputs.find((el) => classify(el) === "liability") || null;

    if (!liability) {
      liability =
        inputs.find((el) => el !== odd && classify(el) === "liability") ||
        inputs.find((el) => el !== odd && /max-w-20|w-full/i.test(String(el.className || ""))) ||
        inputs.filter((el) => el !== odd).slice(-1)[0] ||
        null;
    }
    if (!stake) stake = inputs.find((el) => el !== odd && el !== liability) || null;

    let oddVal = odd ? norm(odd.value) : "";
    const oddNum = Number(oddVal);
    // nunca reportar atalho 10/20/100 como odd do sistema
    if (oddVal && isQuickAmount(oddNum) && Number.isInteger(oddNum)) {
      oddVal = "";
    }

    const body = textOf(document.body);
    let selection = "";
    if (/contra\s*\(\s*lay\s*\)/i.test(body) && /\b3\s*[-–x×]\s*3\b/.test(body)) selection = "Lay 3-3";
    else if (/contra\s*\(\s*lay\s*\)/i.test(body)) selection = "Lay";

    return {
      ok: inputs.length > 0 || /contra\s*\(\s*lay\s*\)/i.test(body),
      count: inputs.length,
      odd: oddVal,
      stake: stake ? norm(stake.value) : "",
      liability: liability ? norm(liability.value) : "",
      selection,
      href: location.href,
      hasLiabilityEl: !!liability,
      hasOddEl: !!odd,
      totalInputs: allInputs().length,
    };
  }

  function apply(amount, side) {
    const amt = norm(amount) || "100";
    const snap = read();

    if (clickQuickAmount(amt)) {
      return {
        ok: true,
        field: "atalho-" + amt,
        amount: amt,
        odd: snap.odd,
        count: snap.count,
        href: location.href,
        method: "quick-button",
      };
    }

    let inputs = allInputs().filter(
      (el) => el.getAttribute("data-slot") === "input" || el.inputMode === "decimal",
    );
    const slip = inputs.filter(inBetslip);
    if (slip.length) inputs = slip;

    const odd = pickOddInput(inputs);

    const targets = [];
    for (const el of inputs) {
      if (el === odd) continue;
      const k = classify(el);
      if ((side || "lay") === "lay") {
        if (k === "liability" || k === "stake" || k === "" || !norm(el.value)) targets.push(el);
      } else {
        if (k === "stake" || k === "liability" || k === "") targets.push(el);
      }
    }

    if (!targets.length) {
      for (const el of allInputs()) {
        if (el.getAttribute("data-slot") !== "input") continue;
        if (el === odd) continue;
        const n = Number(norm(el.value));
        if (looksLikeOdd(n)) continue;
        targets.push(el);
      }
    }

    // Nunca preencher o input classificado como odd
    const uniq = [...new Set(targets)].filter((el) => el !== odd && classify(el) !== "odd");
    if (!uniq.length) {
      return {
        ok: false,
        error: "Campo Responsabilidade/Stake não encontrado",
        count: inputs.length,
        totalInputs: allInputs().length,
        odd: snap.odd,
        href: location.href,
      };
    }

    for (const el of uniq) {
      setVal(el, amt);
      setTimeout(() => setVal(el, amt), 40);
      setTimeout(() => setVal(el, amt), 150);
    }

    setTimeout(() => clickQuickAmount(amt), 80);

    return {
      ok: true,
      field: "inputs",
      amount: amt,
      odd: snap.odd,
      count: inputs.length,
      filled: uniq.length,
      href: location.href,
      method: "input",
    };
  }

  window.__BA_SLIP__ = { read, apply };
})();

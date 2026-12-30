/**
 * underwriting-demo.js — Front end for the same-day underwriting demo.
 * Cases come from underwriting-cases.json; decisions come from
 * POST /api/underwrite (infra/lambda/underwriting/).
 */
(function () {
  'use strict';

  var selected = null;
  var running = false;
  var lastRun = null;

  var STEP_TITLES = {
    application: 'Application received',
    rules: 'Rules engine',
    agent: 'AI agent',
    get_prescription_history: 'Prescription history',
    get_driving_record: 'Driving record',
    get_physician_notes: 'Physician notes',
    submit_review: 'AI findings',
    decision: 'How the decision was combined',
    approve: 'Instant approval',
    refer: 'Underwriter review',
  };

  var byId = function (id) { return document.getElementById(id); };

  function el(tag, text, className) {
    var node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function list(items) {
    var ul = el('ul');
    items.forEach(function (item) { ul.appendChild(el('li', item)); });
    return ul;
  }

  function facts(dl, rows) {
    dl.textContent = '';
    rows.forEach(function (row) {
      dl.appendChild(el('dt', row[0]));
      dl.appendChild(el('dd', row[1]));
    });
    return dl;
  }

  function joined(items) {
    return items.length ? items.join(', ') : 'None';
  }

  function applicationRows(a) {
    return [
      ['Age', String(a.age)],
      ['Coverage', '$' + a.faceAmount.toLocaleString('en-US') + ', ' + a.termYears + '-year term'],
      ['Height / weight', Math.floor(a.heightInches / 12) + '′ ' + (a.heightInches % 12) + '″, ' + a.weightPounds + ' lb'],
      ['Tobacco', a.tobacco ? 'Yes' : 'No'],
      ['Conditions', joined(a.disclosedConditions)],
      ['Medications', joined(a.disclosedMedications)],
    ];
  }

  function prescriptionLines(evidence) {
    return evidence.prescriptions.map(function (p) {
      return p.drug + ' — treats ' + p.treats + ', ' + count(p.fills, 'fill');
    });
  }

  function drivingLines(evidence) {
    return evidence.drivingRecord.map(function (v) { return v.violation + ', ' + v.yearsAgo + ' years ago'; });
  }

  function count(n, word) {
    return n + ' ' + word + (n === 1 ? '' : 's');
  }

  function setStep(name, state, note) {
    var node = document.querySelector('[data-step="' + name + '"]');
    if (state) node.setAttribute('data-state', state);
    else node.removeAttribute('data-state');
    node.querySelector('span').textContent = note || '';
  }

  function resetFlow() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-step]'), function (node) {
      setStep(node.getAttribute('data-step'));
    });
  }

  function pause() {
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    return new Promise(function (resolve) { setTimeout(resolve, reduced ? 0 : 700); });
  }

  // The API answers in one response, so this replays the steps it recorded,
  // slowly enough to follow.
  async function replay(result, evidence) {
    var rules = result.rules;
    var review = result.review;
    var approved = result.decision.outcome === 'approve';
    var found = {
      get_prescription_history: evidence.prescriptions.length ? count(evidence.prescriptions.length, 'prescription') : 'None on file',
      get_driving_record: evidence.drivingRecord.length ? count(evidence.drivingRecord.length, 'violation') : 'Clean',
      get_physician_notes: 'Notes read',
    };

    if (rules.outcome === 'approve') setStep('rules', 'done', 'All rules passed');
    else setStep('rules', 'flag', count(rules.reasons.length, 'reason') + ' to refer');
    await pause();

    setStep('agent', 'active', 'Choosing records…');
    await pause();
    var read = review.toolCalls.filter(function (name, i, all) {
      return found[name] && all.indexOf(name) === i;
    });
    for (var i = 0; i < read.length; i++) {
      setStep(read[i], 'active', 'Reading…');
      await pause();
      setStep(read[i], 'done', found[read[i]]);
    }
    setStep('agent', read.length ? 'done' : 'flag', count(read.length, 'record') + ' requested');

    setStep('submit_review', 'active', 'Reviewing…');
    await pause();
    if (review.status === 'failed') setStep('submit_review', 'flag', 'Review did not complete');
    else if (review.concerns.length) setStep('submit_review', 'flag', count(review.concerns.length, 'concern') + ' raised');
    else setStep('submit_review', 'done', 'No concerns');

    setStep('decision', 'active', 'Deciding…');
    await pause();
    if (approved) {
      setStep('decision', 'done', 'No reason to refer');
      setStep('approve', 'done', result.decision.rateClass);
      setStep('refer', 'skipped', 'Not needed');
    } else {
      setStep('decision', 'flag', 'Needs a person');
      setStep('approve', 'skipped', 'Not eligible');
      setStep('refer', 'flag', 'Waiting for a decision');
    }
  }

  function concernList(concerns) {
    return list(concerns.map(function (c) {
      return c.title + ' — “' + c.quote + '” (' + c.source.replace(/_/g, ' ') +
        (c.verified ? ', quote verified)' : ', quote NOT verified)');
    }));
  }

  function evidenceDetail(step, lines, empty) {
    if (lastRun.result.review.toolCalls.indexOf(step) === -1) return [el('p', 'The agent did not read this record.')];
    return [
      el('p', 'This is what the agent’s ' + step + ' tool returned:'),
      lines.length ? list(lines) : el('p', empty),
    ];
  }

  // What each flow chart step shows when selected, built from the last run.
  function describe(step) {
    var demoCase = lastRun.demoCase;
    var evidence = demoCase.evidence;
    var rules = lastRun.result.rules;
    var review = lastRun.result.review;
    var decision = lastRun.result.decision;
    var approved = decision.outcome === 'approve';

    switch (step) {
      case 'application':
        return [facts(el('dl', undefined, 'uw-facts'), applicationRows(demoCase.application))];

      case 'rules': {
        var table = el('table', undefined, 'uw-checks');
        var head = table.createTHead().insertRow();
        ['Rule tested', 'Found', 'Result'].forEach(function (title) {
          var th = el('th', title);
          th.scope = 'col';
          head.appendChild(th);
        });
        var body = table.createTBody();
        rules.checks.forEach(function (check) {
          var row = body.insertRow();
          [check.rule, check.found, check.passed ? '✓ Pass' : '✗ Refer'].forEach(function (text) {
            row.appendChild(el('td', text));
          });
        });
        var passed = rules.checks.filter(function (check) { return check.passed; }).length;
        return [
          el('p', passed + ' of ' + rules.checks.length + ' checks passed. The thresholds are illustrative.'),
          table,
        ];
      }

      case 'agent': {
        var instructions = el('ul');
        review.instructions.split('\n').forEach(function (line) { instructions.appendChild(el('li', line)); });
        return [
          el('p', 'Amazon Nova Lite on Amazon Bedrock. Tools called, in order: ' + (review.toolCalls.join(' → ') || 'none') + '.'),
          el('p', 'Instructions given to the agent:'),
          instructions,
        ];
      }

      case 'get_prescription_history':
        return evidenceDetail(step, prescriptionLines(evidence), 'No prescriptions on file.');

      case 'get_driving_record':
        return evidenceDetail(step, drivingLines(evidence), 'No violations on record.');

      case 'get_physician_notes':
        return review.toolCalls.indexOf(step) === -1
          ? evidenceDetail(step, [], '')
          : [el('p', 'This is what the agent’s ' + step + ' tool returned:'), el('blockquote', evidence.physicianNotes)];

      case 'submit_review':
        if (review.status === 'failed') return [el('p', 'The review did not complete, so the case goes to a person.')];
        return [
          el('p', review.summary),
          review.concerns.length ? concernList(review.concerns) : el('p', 'No concerns raised.'),
        ];

      case 'decision':
        return [
          el('p', 'A reason from either the rules or the AI review sends the case to a person. The AI can add a reason but can’t remove one.'),
          list([
            'Rules engine: ' + (rules.outcome === 'approve' ? 'passed' : count(rules.reasons.length, 'reason') + ' to refer'),
            'AI review: ' + (review.status === 'failed' ? 'did not complete' : count(review.concerns.length, 'concern')),
            'Outcome: ' + (approved ? 'instant approval' : 'underwriter review'),
          ]),
        ];

      case 'approve':
        return approved
          ? [el('p', 'Approved as ' + decision.rateClass + '. ' + rules.rateBasis)]
          : [el('p', 'Not eligible for instant approval:'), list(decision.reasons)];

      case 'refer':
        if (approved) return [el('p', 'Not needed. Neither the rules nor the AI review found a reason to refer.')];
        return [
          el('p', 'Sent to an underwriter because:'),
          list(decision.reasons),
          el('p', lastRun.human || 'Waiting for a decision. Use the review panel below.'),
        ];

      default:
        return [];
    }
  }

  function stepNode(name) {
    return document.querySelector('[data-step="' + name + '"]');
  }

  function closeDetail() {
    var open = byId('step-detail');
    if (open) open.remove();
    Array.prototype.forEach.call(document.querySelectorAll('[data-step]'), function (node) {
      node.removeAttribute('aria-expanded');
      node.removeAttribute('aria-controls');
    });
  }

  function openDetail(name) {
    closeDetail();
    var node = stepNode(name);
    var detail = el('div', undefined, 'uw-detail');
    detail.id = 'step-detail';
    detail.setAttribute('role', 'region');
    detail.setAttribute('aria-label', STEP_TITLES[name]);
    detail.appendChild(el('h3', STEP_TITLES[name]));
    describe(name).forEach(function (child) { detail.appendChild(child); });

    // Boxes that sit side by side get their details under the whole row.
    var row = node.closest('.flow-row');
    var branch = node.closest('.flow-branch');
    if (row) row.after(detail);
    else if (branch) branch.appendChild(detail);
    else node.after(detail);

    node.setAttribute('aria-expanded', 'true');
    node.setAttribute('aria-controls', 'step-detail');
  }

  function enableSteps(enabled) {
    Array.prototype.forEach.call(document.querySelectorAll('[data-step]'), function (node) {
      node.disabled = !enabled;
    });
    byId('flow-hint').hidden = !enabled;
  }

  function resetResult() {
    lastRun = null;
    closeDetail();
    enableSteps(false);
    resetFlow();
    byId('result-panel').textContent = '';
    byId('result-panel').appendChild(el('p', 'Run underwriting to see the decision.', 'uw-muted'));
    byId('underwriter-panel').hidden = true;
    byId('underwriter-note').value = '';
    byId('underwriter-outcome').textContent = '';
  }

  function select(demoCase, button) {
    if (running) return;
    selected = demoCase;
    Array.prototype.forEach.call(byId('case-list').children, function (b) {
      b.setAttribute('aria-pressed', String(b === button));
    });

    var e = demoCase.evidence;
    facts(byId('application-facts'), applicationRows(demoCase.application));
    facts(byId('evidence-facts'), [
      ['Prescriptions', joined(e.prescriptions.map(function (p) { return p.drug + ' (' + p.fills + ' fills)'; }))],
      ['Driving record', joined(drivingLines(e))],
      ['Physician notes', e.physicianNotes],
    ]);
    byId('case-detail').hidden = false;
    resetResult();
  }

  function renderResult(result) {
    var panel = byId('result-panel');
    var decision = result.decision;
    var approved = decision.outcome === 'approve';
    panel.textContent = '';

    panel.appendChild(el('p',
      approved ? 'Approved instantly — ' + decision.rateClass : 'Referred to an underwriter',
      'uw-decision ' + (approved ? 'uw-approve' : 'uw-refer')));
    panel.appendChild(el('p', 'The run took ' + (result.elapsedMs / 1000).toFixed(1) +
      ' seconds. The chart replays its steps more slowly.', 'uw-muted'));

    byId('underwriter-panel').hidden = approved;

    // Open the step that first called for a person, or the combined decision.
    var flagged = document.querySelector('.flow [data-state="flag"]');
    enableSteps(true);
    openDetail(flagged ? flagged.getAttribute('data-step') : 'decision');
  }

  function showError(message) {
    var panel = byId('result-panel');
    panel.textContent = '';
    panel.appendChild(el('p', message, 'uw-muted'));
  }

  function run() {
    if (!selected || running) return;
    var demoCase = selected;
    running = true;
    var button = byId('run-button');
    button.disabled = true;
    resetResult();
    showError('Running the rules and the evidence review…');
    setStep('application', 'done', demoCase.label);
    setStep('rules', 'active', 'Checking…');
    byId('result').scrollIntoView({ block: 'start' });

    fetch('/api/underwrite', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ caseId: demoCase.id }),
    })
      .then(function (res) {
        return res.json().then(function (data) {
          if (!res.ok) throw new Error(data.message || 'Request failed.');
          return replay(data, demoCase.evidence).then(function () {
            lastRun = { demoCase: demoCase, result: data, human: '' };
            renderResult(data);
          });
        });
      })
      .catch(function (err) {
        console.error('Underwriting demo failed.', err);
        resetFlow();
        showError('The demo is unavailable right now. Please try again shortly.');
      })
      .finally(function () {
        running = false;
        button.disabled = false;
      });
  }

  byId('run-button').addEventListener('click', run);

  byId('flow').addEventListener('click', function (event) {
    var node = event.target.closest('[data-step]');
    if (!node || node.disabled) return;
    if (node.getAttribute('aria-expanded') === 'true') closeDetail();
    else openDetail(node.getAttribute('data-step'));
  });

  Array.prototype.forEach.call(document.querySelectorAll('[data-action]'), function (button) {
    button.addEventListener('click', function () {
      var note = byId('underwriter-note').value.trim();
      var recorded = button.getAttribute('data-action') + ' by underwriter (simulated). Reasoning: ' + note;
      if (note) {
        setStep('refer', 'done', button.getAttribute('data-action') + ' (simulated)');
        lastRun.human = recorded;
        if (stepNode('refer').getAttribute('aria-expanded') === 'true') openDetail('refer');
      }
      byId('underwriter-outcome').textContent = note
        ? recorded
        : 'Add your reasoning first. Every human decision needs one.';
    });
  });

  fetch('underwriting-cases.json')
    .then(function (res) {
      if (!res.ok) throw new Error('Failed to load cases: ' + res.status);
      return res.json();
    })
    .then(function (data) {
      byId('disclaimer').textContent = data.disclaimer;
      data.cases.forEach(function (demoCase) {
        var button = el('button', undefined, 'uw-case');
        button.type = 'button';
        button.setAttribute('aria-pressed', 'false');
        button.appendChild(el('strong', demoCase.label));
        button.appendChild(el('span', demoCase.teaser));
        button.addEventListener('click', function () { select(demoCase, button); });
        byId('case-list').appendChild(button);
      });
    })
    .catch(function (err) {
      console.error('Underwriting cases could not be loaded.', err);
      byId('disclaimer').textContent = 'Demo cases are not available right now.';
    });
}());

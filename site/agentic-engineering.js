/**
 * agentic-engineering.js — Renders site/agentic-engineering.json.
 *
 * Same "content as data" pattern as build.js: vanilla JS, no build step.
 */
(function () {
  'use strict';

  function esc(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fill(id, items, toHtml) {
    var el = document.getElementById(id);
    if (el && Array.isArray(items)) el.innerHTML = items.map(toHtml).join('');
  }

  function card(item) {
    return '<div class="highlight-card">' +
      '<h3>' + esc(item.title) + '</h3>' +
      '<p>' + esc(item.description) + '</p>' +
      (item.gate ? '<p><strong>Gate:</strong> ' + esc(item.gate) + '</p>' : '') +
      '</div>';
  }

  function listItem(text) {
    return '<li>' + esc(text) + '</li>';
  }

  function render(data) {
    document.getElementById('agentic-framing').textContent = data.framing;
    fill('evidence-grid', data.evidence, card);
    fill('stages-grid', data.stages, card);
    fill('guardrails-list', data.guardrails, listItem);
    fill('people-grid', data.people, card);
    fill('measures-list', data.measures, listItem);
  }

  fetch('agentic-engineering.json')
    .then(function (res) {
      if (!res.ok) throw new Error('Failed to load content: ' + res.status);
      return res.json();
    })
    .then(render)
    .catch(function (err) {
      console.error('Agentic engineering content could not be loaded.', err);
      document.getElementById('agentic-framing').textContent = 'Content is not available right now.';
    });
}());

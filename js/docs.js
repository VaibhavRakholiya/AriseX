/**
 * FlowBoard — Project Doc Module (TASK-896)
 * One-page free-text doc per project, for notes/data about that project.
 * Stored on the project record (`notes`) and synced like any other field.
 */

const Docs = (() => {
    let _currentProjectId = null;
    let _saveDebounce = null;

    function render(projectId) {
        _currentProjectId = projectId;

        const container = document.getElementById('docContainer');
        const titleEl    = document.getElementById('docViewTitle');
        if (!container) return;

        const proj = projectId ? State.Projects.get(projectId) : null;
        if (titleEl) titleEl.textContent = proj ? proj.name : 'Doc';

        if (!projectId || !proj) {
            container.innerHTML = UI.emptyState({
                icon: 'fa-file-lines',
                title: 'No project selected',
                body: 'Choose a project from the sidebar to view its doc.',
                grow: true,
            });
            return;
        }

        const notes = proj.notes || '';
        container.innerHTML = notes
            ? `<div class="form-control doc-view" id="docView" tabindex="0">${UI.linkify(notes)}</div>`
            : `<textarea class="form-control doc-textarea" id="docTextarea"
                   placeholder="Notes, links, credentials, decisions — anything worth keeping about this project…"></textarea>`;

        bindView(projectId);
    }

    /** Rendered view (clickable links) by default; clicking anywhere but a link switches to the edit textarea. */
    function bindView(projectId) {
        document.getElementById('docView')?.addEventListener('click', (e) => {
            if (e.target.closest('a')) return;
            renderEditor(projectId);
        });
        bindEditor(projectId);
    }

    function renderEditor(projectId) {
        const proj = State.Projects.get(projectId);
        const container = document.getElementById('docContainer');
        if (!container || !proj) return;
        container.innerHTML = `
            <textarea class="form-control doc-textarea" id="docTextarea"
                      placeholder="Notes, links, credentials, decisions — anything worth keeping about this project…">${UI.escHtml(proj.notes || '')}</textarea>`;
        const ta = document.getElementById('docTextarea');
        ta.focus();
        bindEditor(projectId);
    }

    function bindEditor(projectId) {
        const ta = document.getElementById('docTextarea');
        if (!ta) return;
        ta.addEventListener('input', () => {
            clearTimeout(_saveDebounce);
            const text = ta.value;
            _saveDebounce = setTimeout(() => {
                State.Projects.update(projectId, { notes: text });
            }, 500);
        });
        ta.addEventListener('blur', () => {
            clearTimeout(_saveDebounce);
            State.Projects.update(projectId, { notes: ta.value });
            render(projectId);
        });
    }

    function init() {
        document.getElementById('boardDocBtn')?.addEventListener('click', () => {
            const { projectId } = Router.getCurrent();
            if (projectId != null) Router.navigate('doc', projectId);
        });
        document.getElementById('docBackToBoardBtn')?.addEventListener('click', () => {
            const { projectId } = Router.getCurrent();
            if (projectId != null) Router.navigate('board', projectId);
        });
    }

    return { init, render };
})();

window.Docs = Docs;

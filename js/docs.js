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

        container.innerHTML = `
            <textarea class="form-control doc-textarea" id="docTextarea"
                      placeholder="Notes, links, credentials, decisions — anything worth keeping about this project…">${UI.escHtml(proj.notes || '')}</textarea>`;

        document.getElementById('docTextarea')?.addEventListener('input', (e) => {
            clearTimeout(_saveDebounce);
            const text = e.target.value;
            _saveDebounce = setTimeout(() => {
                State.Projects.update(projectId, { notes: text });
            }, 500);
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

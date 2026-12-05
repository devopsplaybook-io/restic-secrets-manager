<template>
  <div>
    <div class="page-header">
      <div>
        <h1>Projects</h1>
        <small class="text-muted">Secrets synchronized with restic repositories</small>
      </div>
      <button v-if="authStore.isAdmin" @click="openCreateProject">
        <i class="bi bi-plus-lg"/> Create Project
      </button>
    </div>

    <div v-if="error" class="error-message">{{ error }}</div>

    <FirstRunChecklist :projects="projects" @create-project="openCreateProject"/>

    <div v-if="projects.length > 0" class="projects-grid">
      <article v-for="project in projects" :key="project.id" class="project-card">
        <header>
          <NuxtLink :to="`/projects/${project.id}`" class="project-name">
            <i class="bi bi-box-seam"/> {{ project.name }}
          </NuxtLink>
          <span v-if="authStore.isAdmin" class="icon-actions">
            <button class="icon-btn icon-btn--danger" title="Delete project" @click="confirmDeleteProject(project)">
              <i class="bi bi-trash3-fill"/>
            </button>
          </span>
        </header>
        <p class="text-muted project-description">{{ project.description || "No description" }}</p>
        <footer class="project-card-footer">
          <div v-if="project.hasLocalChanges || statusOf(project.id)" class="card-badges">
            <template v-if="project.hasLocalChanges">
              <button
                class="badge badge-warn badge-btn"
                title="Secrets were modified since the last synchronization: review what discarding would restore"
                @click="openPreview(project, 'discard')"
              >
                <i class="bi bi-pencil-fill"/> Review changes
              </button>
              <button
                class="btn-discard"
                title="Restore the last synchronized snapshot, losing the local changes"
                @click="openPreview(project, 'discard')"
              >
                <i class="bi bi-arrow-counterclockwise"/> Discard
              </button>
            </template>
            <span v-if="statusOf(project.id) === 'checking'" class="badge badge-muted">
              <i class="bi bi-arrow-repeat spin"/> Checking remote…
            </span>
            <span
              v-else-if="statusOf(project.id) === 'failed'"
              class="badge badge-muted"
              title="The repository could not be checked for remote changes"
            >
              <i class="bi bi-exclamation-triangle"/> Remote check failed
            </span>
            <span v-else-if="statusOf(project.id)?.needsPull" class="badge badge-info">
              <i class="bi bi-cloud-download"/> Remote changes available
            </span>
          </div>
          <div class="footer-meta">
            <div class="sync-status">
              <template v-if="project.lastSyncSnapshotTime">
                <i class="bi bi-check-circle-fill sync-ok"/>
                <small>Synced {{ formatTime(project.lastSyncSnapshotTime) }}</small>
              </template>
              <template v-else>
                <i class="bi bi-circle sync-none"/>
                <small>Never synchronized</small>
              </template>
            </div>
            <div class="project-meta">
              <small class="text-muted">
                {{ project.secretCount }} secret{{ project.secretCount === 1 ? "" : "s" }}
              </small>
            </div>
          </div>
        </footer>
        <div class="sync-actions">
          <button class="secondary" @click="openPreview(project, 'pull')">
            <i class="bi bi-cloud-download"/> Pull
          </button>
          <button class="secondary" :disabled="syncing === project.id" @click="pushProject(project)">
            <i class="bi bi-cloud-upload"/> Push
          </button>
          <button class="secondary" @click="openHistory(project)">
            <i class="bi bi-clock-history"/> History
          </button>
          <NuxtLink :to="`/projects/${project.id}`" role="button" class="outline-link">
            <i class="bi bi-key"/> Secrets
          </NuxtLink>
        </div>
      </article>
    </div>
    <div v-else class="empty-state">
      <i class="bi bi-box-seam"/>
      <p>No projects yet.</p>
      <button v-if="authStore.isAdmin" @click="openCreateProject">
        <i class="bi bi-plus-lg"/> Create your first project
      </button>
      <small v-else class="text-muted">
        Ask an administrator to create a project and grant you access.
      </small>
    </div>
    <!-- CREATE PROJECT MODAL -->
    <dialog v-if="showCreateModal" ref="create-project" @click.self="closeCreateModal" @close="onCreateModalClosed">
      <article>
        <header>
          <button aria-label="Close" class="close-btn" @click="closeCreateModal"><i class="bi bi-x-lg"/></button>
          <h3><i class="bi bi-plus-lg"/> Create Project</h3>
        </header>

        <!-- Step 1: settings form -->
        <template v-if="createStep === 'form'">
          <label>
            Name
            <input v-model="projectForm.name" type="text" placeholder="Project name" required >
          </label>
          <label>
            Description
            <input v-model="projectForm.description" type="text" placeholder="Optional description" >
          </label>
          <label>
            S3 Endpoint
            <input v-model="projectForm.s3Endpoint" type="text" placeholder="s3.example.com" required >
          </label>
          <label>
            S3 Bucket
            <input v-model="projectForm.s3Bucket" type="text" placeholder="bucket" required >
          </label>
          <label>
            Repository Prefix
            <input v-model="projectForm.repoPrefix" type="text" placeholder="Defaults to the project name" >
          </label>
          <label>
            S3 Region (optional)
            <input v-model="projectForm.s3Region" type="text" placeholder="Auto-detected when empty" >
          </label>
          <label>
            S3 Bucket Lookup
            <select v-model="projectForm.s3BucketLookup">
              <option value="dns">dns</option>
              <option value="path">path</option>
              <option value="auto">auto</option>
            </select>
          </label>
          <label>
            S3 Access Key ID
            <input v-model="projectForm.s3AccessKeyId" type="text" placeholder="Access key" required >
          </label>
          <label>
            S3 Secret Access Key
            <input v-model="projectForm.s3SecretAccessKey" type="password" placeholder="Secret key" required >
          </label>
          <label>
            Restic Password
            <input v-model="projectForm.resticPassword" type="password" placeholder="Repository password" required >
          </label>
          <div v-if="testError" class="error-message">{{ testError }}</div>
          <div v-if="testResult" class="test-result" :class="`test-result--${testResult.status}`">
            <i class="bi" :class="testResultIcon"/>
            <span>{{ testResult.message }}</span>
            <ul v-if="testResult.warnings && testResult.warnings.length > 0" class="test-result-warnings">
              <li v-for="warning in testResult.warnings" :key="warning">
                {{ warning }}
              </li>
            </ul>
          </div>
          <footer class="dialog-footer">
            <button class="secondary" @click="closeCreateModal">Cancel</button>
            <button class="secondary" :disabled="testing || creating" @click="testConnection">
              <i v-if="testing" class="bi bi-arrow-repeat spin"/>
              {{ testing ? "Testing…" : "Test connection" }}
            </button>
            <button :disabled="testing || creating" @click="continueToReview">Continue</button>
          </footer>
        </template>

        <!-- Step 2: review of the immutable settings -->
        <template v-else>
          <p class="review-warning">
            <i class="bi bi-exclamation-triangle-fill"/>
            These settings cannot be changed after creation: review them
            carefully before creating the project.
          </p>
          <div class="review-grid">
            <div><small class="text-muted">Name</small><div>{{ projectForm.name }}</div></div>
            <div><small class="text-muted">Description</small><div>{{ projectForm.description || "None" }}</div></div>
            <div><small class="text-muted">S3 Endpoint</small><div>{{ projectForm.s3Endpoint }}</div></div>
            <div><small class="text-muted">S3 Bucket</small><div>{{ projectForm.s3Bucket }}</div></div>
            <div><small class="text-muted">Repository Prefix</small><div>{{ effectiveRepoPrefix || "None" }}</div></div>
            <div v-if="projectForm.s3Region"><small class="text-muted">S3 Region</small><div>{{ projectForm.s3Region }}</div></div>
            <div><small class="text-muted">S3 Bucket Lookup</small><div>{{ projectForm.s3BucketLookup }}</div></div>
            <div><small class="text-muted">S3 Access Key ID</small><div class="mono">{{ projectForm.s3AccessKeyId }}</div></div>
            <div><small class="text-muted">S3 Secret Access Key</small><div>{{ maskedValue }} (configured)</div></div>
            <div><small class="text-muted">Restic Password</small><div>{{ maskedValue }} (configured)</div></div>
            <div class="review-url">
              <small class="text-muted">Repository URL</small>
              <div class="mono">{{ reviewRepositoryUrl }}</div>
            </div>
          </div>
          <div v-if="createError" class="error-message">{{ createError }}</div>
          <footer class="dialog-footer">
            <button class="secondary" @click="backToForm">Back</button>
            <button :disabled="creating || testing" @click="createProject">
              {{ creating ? "Creating…" : "Create project" }}
            </button>
          </footer>
        </template>
      </article>
    </dialog>

    <!-- DELETE CONFIRM MODAL -->
    <dialog v-if="showDeleteConfirm" ref="delete-project" @click.self="deleteModal.close()" @close="onDeleteModalClosed">
      <article>
        <header>
          <button aria-label="Close" class="close-btn" @click="deleteModal.close()"><i class="bi bi-x-lg"/></button>
          <h3><i class="bi bi-exclamation-triangle-fill"/> Delete Project</h3>
        </header>
        <p>
          Are you sure you want to delete project
          <strong>{{ deleteTarget?.name }}</strong
          >? All its secrets will be removed from the application (the restic
          repository is not modified).
        </p>
        <p>This action cannot be undone.</p>
        <footer>
          <button class="secondary" @click="deleteModal.close()">Cancel</button>
          <button class="contrast" :disabled="deleting" @click="executeDelete">
            {{ deleting ? "Deleting…" : "Delete" }}
          </button>
        </footer>
      </article>
    </dialog>

    <!-- SYNC RESULT MODAL -->
    <dialog v-if="showSyncModal" ref="sync-result" @click.self="closeSyncModal" @close="onSyncModalClosed">
      <article>
        <header>
          <button aria-label="Close" class="close-btn" @click="closeSyncModal"><i class="bi bi-x-lg"/></button>
          <h3><i class="bi bi-arrow-repeat"/> Synchronization Result</h3>
        </header>
        <p>{{ syncResult?.message }}</p>
        <footer>
          <button @click="closeSyncModal">Close</button>
        </footer>
      </article>
    </dialog>
    <!-- SYNC PREVIEW MODAL (pull, discard and remote-change reviews) -->
    <SyncPreviewModal
      v-if="previewState"
      :project="previewState.project"
      :mode="previewState.mode"
      :snapshot-id="previewState.snapshotId"
      @closed="onPreviewClosed"
      @done="onPreviewDone"
    />

    <!-- SNAPSHOT HISTORY MODAL -->
    <SnapshotHistoryModal
      v-if="historyProject"
      :project="historyProject"
      @closed="historyProject = null"
      @restored="onHistoryRestored"
    />
  </div>
</template>

<script setup>
import api from "../utils/api";
import { MASKED_VALUE } from "../utils/sync-preview";
const authStore = useAuthStore();

const projects = ref([]);
const error = ref("");

const createModal = useModalDialog("create-project");
const showCreateModal = createModal.isOpen;
const creating = ref(false);
const projectForm = ref({});
// "form" collects the settings, "review" confirms them before creation
const createStep = ref("form");
const testing = ref(false);
const testResult = ref(null);
const testError = ref("");
const createError = ref("");

const deleteModal = useModalDialog("delete-project");
const showDeleteConfirm = deleteModal.isOpen;
const deleteTarget = ref(null);
const deleting = ref(false);

const syncModal = useModalDialog("sync-result");
const showSyncModal = syncModal.isOpen;
const syncing = ref("");
const syncResult = ref(null);

// Remote snapshot check per project card:
// "checking" | "failed" | { needsPull, remoteLatestSnapshotTime }
const statuses = ref({});

// Open change preview: { project, mode: "pull" | "discard", snapshotId? }
const previewState = ref(null);

const historyProject = ref(null);

const defaultForm = () => ({
  name: "",
  description: "",
  s3Endpoint: "",
  s3Bucket: "",
  repoPrefix: "",
  s3Region: "",
  s3BucketLookup: "dns",
  s3AccessKeyId: "",
  s3SecretAccessKey: "",
  resticPassword: "",
});

onMounted(async () => {
  authStore.init();
  if (!authStore.isAuthenticated) {
    useRouter().push("/login");
    return;
  }
  await loadProjects();
  await checkStatuses();
});

async function loadProjects() {
  try {
    const res = await api.get("/projects");
    projects.value = res.data.projects || [];
  } catch (e) {
    error.value = e.response?.data?.error || "Unable to load projects";
  }
}

function statusOf(id) {
  return statuses.value[id] || null;
}

// Ask the server, in one call, whether the repositories hold remote
// changes to pull (the server caches the per-project restic checks)
async function checkStatuses() {
  const ids = projects.value.map((project) => project.id);
  const checking = { ...statuses.value };
  for (const id of ids) {
    checking[id] = "checking";
  }
  statuses.value = checking;
  try {
    const res = await api.get("/projects/status");
    const statusesMap = res.data.statuses || {};
    const next = {};
    for (const id of ids) {
      const status = statusesMap[id];
      next[id] =
        status && !status.error
          ? {
              needsPull: status.needsPull,
              remoteLatestSnapshotTime: status.remoteLatestSnapshotTime,
            }
          : "failed";
    }
    statuses.value = next;
  } catch {
    const failed = {};
    for (const id of ids) {
      failed[id] = "failed";
    }
    statuses.value = failed;
  }
}

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

// Create

function openCreateProject() {
  projectForm.value = defaultForm();
  createStep.value = "form";
  testResult.value = null;
  testError.value = "";
  createError.value = "";
  createModal.open();
}

function closeCreateModal() {
  createModal.close();
}

function onCreateModalClosed() {
  createModal.onClose();
}

// Any field edit invalidates a previous connection test result
watch(
  projectForm,
  () => {
    testResult.value = null;
    testError.value = "";
  },
  { deep: true },
);

const maskedValue = MASKED_VALUE;

function slugify(name) {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const effectiveRepoPrefix = computed(() => {
  const prefix = (projectForm.value.repoPrefix || "").trim();
  if (prefix) {
    return prefix;
  }
  return slugify(projectForm.value.name || "");
});

const reviewRepositoryUrl = computed(() => {
  const form = projectForm.value;
  if (!form.s3Endpoint || !form.s3Bucket) {
    return "";
  }
  return `s3:https://${form.s3Endpoint}/${form.s3Bucket}/${effectiveRepoPrefix.value}`;
});

const testResultIcon = computed(() => {
  if (!testResult.value) {
    return "";
  }
  if (testResult.value.status === "ok") {
    return "bi-check-circle-fill";
  }
  if (testResult.value.status === "empty") {
    return "bi-info-circle";
  }
  return "bi-exclamation-triangle-fill";
});

function requiredFieldsPresent() {
  const form = projectForm.value;
  return [
    form.name,
    form.s3Endpoint,
    form.s3Bucket,
    form.s3AccessKeyId,
    form.s3SecretAccessKey,
    form.resticPassword,
  ].every((value) => typeof value === "string" && value.trim().length > 0);
}

async function testConnection() {
  testError.value = "";
  testResult.value = null;
  if (!requiredFieldsPresent()) {
    testError.value =
      "Fill in all required fields before testing the connection.";
    return;
  }
  testing.value = true;
  try {
    const res = await api.post("/projects/test-connection", projectForm.value);
    testResult.value = res.data.result;
  } catch (e) {
    testResult.value = {
      status: "error",
      message: e.response?.data?.error || "Unable to test the connection",
    };
  } finally {
    testing.value = false;
  }
}

function continueToReview() {
  createError.value = "";
  createStep.value = "review";
}

function backToForm() {
  createError.value = "";
  createStep.value = "form";
}

async function createProject() {
  creating.value = true;
  createError.value = "";
  try {
    await api.post("/projects", projectForm.value);
    closeCreateModal();
    await loadProjects();
  } catch (e) {
    createError.value =
      e.response?.data?.error || "Unable to create the project";
  } finally {
    creating.value = false;
  }
}

// Delete

function confirmDeleteProject(project) {
  deleteTarget.value = project;
  deleteModal.open();
}

function onDeleteModalClosed() {
  deleteModal.onClose();
  deleteTarget.value = null;
}

async function executeDelete() {
  deleting.value = true;
  try {
    await api.delete(`/projects/${deleteTarget.value.id}`);
    deleteModal.close();
    await loadProjects();
  } catch (e) {
    error.value = e.response?.data?.error || "Unable to delete the project";
    deleteModal.close();
  } finally {
    deleting.value = false;
  }
}

// Pull / Push

function closeSyncModal() {
  syncModal.close();
  syncResult.value = null;
}

function onSyncModalClosed() {
  syncModal.onClose();
  syncResult.value = null;
}

async function pushProject(project) {
  syncing.value = project.id;
  error.value = "";
  try {
    const res = await api.post(`/projects/${project.id}/push`);
    syncResult.value = {
      message: `Pushed secrets to snapshot ${res.data.snapshotId.substring(0, 8)}.`,
    };
    syncModal.open();
    await loadProjects();
    await checkStatuses();
  } catch (e) {
    if (e.response?.status === 409) {
      syncResult.value = {
        message: e.response.data.error,
      };
      syncModal.open();
    } else {
      error.value = e.response?.data?.error || "Push failed";
    }
  } finally {
    syncing.value = "";
  }
}

// Change previews (pull, discard)

function openPreview(project, mode, snapshotId = "") {
  previewState.value = { project, mode, snapshotId };
}

function onPreviewClosed() {
  previewState.value = null;
}

async function onPreviewDone(message) {
  previewState.value = null;
  if (message) {
    syncResult.value = { message };
    syncModal.open();
  }
  await loadProjects();
  await checkStatuses();
}

// Snapshot history

function openHistory(project) {
  historyProject.value = project;
}

async function onHistoryRestored() {
  await loadProjects();
  await checkStatuses();
}
</script>

<style scoped>
.page-header {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  margin-bottom: var(--space-lg);
}

.projects-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 400px), 1fr));
  gap: var(--space-md);
}

.project-card {
  display: grid;
  grid-template-rows: auto auto 1fr auto;
  gap: var(--space-sm);
  min-width: 0;
  /* The card can be narrower than the action row needs; let the actions
     reflow based on the card width instead of overflowing it */
  container-type: inline-size;
}

.project-card > header {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
}

.project-name {
  font-weight: var(--weight-semibold);
  color: var(--color-text);
  text-decoration: none;
  font-size: var(--text-lg);
  overflow-wrap: anywhere;
}
.project-name:hover {
  color: var(--color-primary);
}

.project-description {
  margin: 0;
}

.project-card > footer {
  display: grid;
  /* article > footer flows its children into columns (badges and metadata);
     the card stacks them instead */
  grid-auto-flow: row;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-xs);
  align-content: start;
}

.footer-meta {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
}

.card-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-xs);
}

.badge {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2xs);
  font-size: var(--text-sm);
  border-radius: var(--radius-full);
  padding: 0.15em 0.7em;
  width: fit-content;
}

.badge-warn {
  background: color-mix(in srgb, var(--color-warning) 15%, transparent);
  color: var(--color-warning);
}

/* A badge that is also an action button (e.g. "Review changes"):
   reset the Pico button styling to keep the badge look */
.badge-btn {
  border: none;
  width: auto;
  margin: 0;
  font-family: inherit;
  cursor: pointer;
}
.badge-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--color-warning) 28%, transparent);
  color: var(--color-warning);
}

.badge-info {
  background: var(--color-primary-soft);
  color: var(--color-primary-text);
}

.badge-muted {
  background: var(--color-surface-hover);
  color: var(--color-text-muted);
}

.btn-discard {
  background: none;
  border: 1px solid color-mix(in srgb, var(--color-danger) 40%, transparent);
  color: var(--color-danger);
  border-radius: var(--radius-full);
  font-size: var(--text-sm);
  padding: 0.15em 0.7em;
  cursor: pointer;
}
.btn-discard:hover:not(:disabled) {
  background: color-mix(in srgb, var(--color-danger) 12%, transparent);
}
.btn-discard:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.spin {
  display: inline-block;
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.sync-status {
  display: flex;
  align-items: center;
  gap: var(--space-2xs);
}

.sync-ok {
  color: var(--color-success);
}

.sync-none {
  color: var(--color-text-muted);
}

.sync-actions {
  display: grid;
  grid-template-columns: 1fr 1fr auto auto;
  gap: var(--space-xs);
}

/* Four actions on one row get cramped below ~420px inside the card; two
   columns keep them readable without overflowing the card */
@container (max-width: 419px) {
  .sync-actions {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.outline-link {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2xs);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: var(--space-xs) var(--space-sm);
  color: var(--color-text);
  text-decoration: none;
  font-size: var(--text-base);
}
.outline-link:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.icon-actions {
  display: flex;
}

.icon-btn {
  background: none;
  border: none;
  cursor: pointer;
  padding: 0.25em 0.5em;
  color: var(--color-text-muted);
  border-radius: var(--radius-sm);
  transition: all 0.15s;
}

.icon-btn:hover {
  background: var(--color-surface-hover);
  color: var(--color-text);
}

.icon-btn--danger:hover {
  background: color-mix(in srgb, var(--color-danger) 15%, transparent);
  color: var(--color-danger);
}

.error-message {
  color: var(--color-danger);
  margin-bottom: var(--space-sm);
  padding: var(--space-sm);
  border: 1px solid var(--color-danger);
  border-radius: var(--radius-sm);
}

.dialog-footer {
  display: grid;
  grid-template-columns: auto 1fr 1fr;
  gap: var(--space-xs);
}

/* Inline connection test outcome inside the create dialog */
.test-result {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-xs);
  padding: var(--space-sm);
  border-radius: var(--radius-sm);
  font-size: var(--text-base);
}

.test-result-warnings {
  flex-basis: 100%;
  margin: 0;
  padding-left: 1.5em;
  font-size: var(--text-sm);
}

.test-result--ok {
  background: color-mix(in srgb, var(--color-success) 12%, transparent);
  color: var(--color-success);
}

.test-result--empty {
  background: var(--color-primary-soft);
  color: var(--color-primary-text);
}

.test-result--error {
  background: color-mix(in srgb, var(--color-danger) 12%, transparent);
  color: var(--color-danger);
}

.review-warning {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  background: color-mix(in srgb, var(--color-warning) 15%, transparent);
  color: var(--color-warning);
  padding: var(--space-sm);
  border-radius: var(--radius-sm);
  margin: 0 0 var(--space-sm);
}

.review-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-sm);
  margin-bottom: var(--space-sm);
}

.review-grid > div > small {
  display: block;
}

.review-url {
  grid-column: 1 / -1;
}

.review-url .mono {
  word-break: break-all;
}

.mono {
  font-family: var(--font-family-mono);
  font-size: var(--text-sm);
}
</style>

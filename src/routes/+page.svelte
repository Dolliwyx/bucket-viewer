<script lang="ts">
	import { onMount } from 'svelte';

	type FolderEntry = {
		key: string;
		name: string;
	};

	type FileEntry = {
		key: string;
		name: string;
		size: number;
		lastModified: string | null;
		isImage: boolean;
	};

	type ObjectsResponse = {
		prefix: string;
		folders: FolderEntry[];
		files: FileEntry[];
		isTruncated: boolean;
		nextContinuationToken: string | null;
	};

	type ApiError = {
		error?: string;
	};

	type Crumb = {
		label: string;
		prefix: string;
	};

	let prefix = $state('');
	let folders = $state<FolderEntry[]>([]);
	let files = $state<FileEntry[]>([]);
	let continuationToken = $state<string | null>(null);
	let isTruncated = $state(false);
	let search = $state('');

	let loading = $state(false);
	let loadingMore = $state(false);
	let uploading = $state(false);
	let creatingFolder = $state(false);
	let deletingKey = $state('');
	let openingKeys = $state<Record<string, boolean>>({});
	let thumbnailUrls = $state<Record<string, string>>({});
	let thumbnailLoading = $state<Record<string, boolean>>({});
	let thumbnailFailed = $state<Record<string, boolean>>({});
	let previewOpen = $state(false);
	let previewUrl = $state('');
	let previewName = $state('');
	let previewLoading = $state(false);
	let previewError = $state('');

	let errorMessage = $state('');
	let statusMessage = $state('');

	let folderName = $state('');
	let selectedFiles = $state<File[]>([]);
	let fileInput: HTMLInputElement | null = null;

	let searchTerm = $derived(search.trim().toLowerCase());
	let filteredFolders = $derived(
		searchTerm.length === 0
			? folders
			: folders.filter((item) => item.key.toLowerCase().includes(searchTerm))
	);
	let filteredFiles = $derived(
		searchTerm.length === 0 ? files : files.filter((item) => item.key.toLowerCase().includes(searchTerm))
	);
	let breadcrumbs = $derived(buildBreadcrumbs(prefix));

	onMount(async () => {
		await fetchObjects();
	});

	function buildBreadcrumbs(currentPrefix: string): Crumb[] {
		const crumbs: Crumb[] = [{ label: 'Bucket root', prefix: '' }];
		const segments = currentPrefix.split('/').filter(Boolean);

		let collected = '';
		for (const segment of segments) {
			collected += `${segment}/`;
			crumbs.push({
				label: segment,
				prefix: collected
			});
		}

		return crumbs;
	}

	function mergeByKey<T extends { key: string }>(currentItems: T[], incomingItems: T[]): T[] {
		const keyed = new Map(currentItems.map((item) => [item.key, item]));
		for (const item of incomingItems) {
			keyed.set(item.key, item);
		}

		return Array.from(keyed.values());
	}

	function sortByName<T extends { name: string }>(items: T[]): T[] {
		return [...items].sort((a, b) => a.name.localeCompare(b.name));
	}

	function prunePerFileState(fileEntries: FileEntry[]): void {
		const keep = new Set(fileEntries.map((item) => item.key));

		thumbnailUrls = Object.fromEntries(Object.entries(thumbnailUrls).filter(([key]) => keep.has(key)));
		thumbnailLoading = Object.fromEntries(
			Object.entries(thumbnailLoading).filter(([key]) => keep.has(key))
		);
		thumbnailFailed = Object.fromEntries(Object.entries(thumbnailFailed).filter(([key]) => keep.has(key)));
		openingKeys = Object.fromEntries(Object.entries(openingKeys).filter(([key]) => keep.has(key)));
	}

	async function requestObjectUrl(key: string): Promise<string> {
		const params = new URLSearchParams({ key });
		const response = await fetch(`/api/object-url?${params.toString()}`);
		const payload = (await response.json()) as { url?: string; error?: string };

		if (!response.ok || !payload.url) {
			throw new Error(payload.error || 'Failed to generate object URL.');
		}

		return payload.url;
	}

	async function loadThumbnail(file: FileEntry): Promise<void> {
		if (!file.isImage || thumbnailUrls[file.key] || thumbnailLoading[file.key]) {
			return;
		}

		thumbnailLoading = { ...thumbnailLoading, [file.key]: true };
		thumbnailFailed = { ...thumbnailFailed, [file.key]: false };

		try {
			const signedUrl = await requestObjectUrl(file.key);
			thumbnailUrls = { ...thumbnailUrls, [file.key]: signedUrl };
		} catch {
			thumbnailFailed = { ...thumbnailFailed, [file.key]: true };
		} finally {
			thumbnailLoading = { ...thumbnailLoading, [file.key]: false };
		}
	}

	function primeThumbnails(fileEntries: FileEntry[]): void {
		for (const file of fileEntries) {
			if (file.isImage) {
				void loadThumbnail(file);
			}
		}
	}

	function markThumbnailFailed(fileKey: string): void {
		thumbnailUrls = Object.fromEntries(Object.entries(thumbnailUrls).filter(([key]) => key !== fileKey));
		thumbnailFailed = { ...thumbnailFailed, [fileKey]: true };
	}

	function openImagePreview(file: FileEntry, signedUrl: string): void {
		previewName = file.name;
		previewUrl = signedUrl;
		previewError = '';
		previewLoading = true;
		previewOpen = true;
	}

	function closeImagePreview(): void {
		previewOpen = false;
		previewUrl = '';
		previewName = '';
		previewError = '';
		previewLoading = false;
	}

	function handlePreviewLoaded(): void {
		previewLoading = false;
	}

	function handlePreviewFailed(): void {
		previewLoading = false;
		previewError = 'Failed to preview this image.';
	}

	function handleWindowKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape' && previewOpen) {
			closeImagePreview();
		}
	}

	function handlePreviewOverlayClick(event: MouseEvent): void {
		if (event.target === event.currentTarget) {
			closeImagePreview();
		}
	}

	function downloadFile(signedUrl: string, fileName: string): void {
		const anchor = document.createElement('a');
		anchor.href = signedUrl;
		anchor.download = fileName;
		anchor.rel = 'noopener';
		anchor.style.display = 'none';
		document.body.append(anchor);
		anchor.click();
		anchor.remove();
	}

	async function fetchObjects(options: { append?: boolean } = {}): Promise<void> {
		const append = options.append ?? false;
		if (append && !continuationToken) {
			return;
		}

		errorMessage = '';
		statusMessage = '';
		append ? (loadingMore = true) : (loading = true);

		try {
			const params = new URLSearchParams();
			if (prefix) {
				params.set('prefix', prefix);
			}

			if (append && continuationToken) {
				params.set('continuationToken', continuationToken);
			}

			const response = await fetch(`/api/objects?${params.toString()}`);
			const payload = (await response.json()) as ObjectsResponse | ApiError;

			if (!response.ok) {
				const apiError = payload as ApiError;
				throw new Error(apiError.error || 'Failed to list bucket objects.');
			}

			const typedPayload = payload as ObjectsResponse;
			prefix = typedPayload.prefix;
			isTruncated = typedPayload.isTruncated;
			continuationToken = typedPayload.nextContinuationToken;

			if (append) {
				folders = sortByName(mergeByKey(folders, typedPayload.folders));
				files = sortByName(mergeByKey(files, typedPayload.files));
			} else {
				folders = sortByName(typedPayload.folders);
				files = sortByName(typedPayload.files);
			}

			prunePerFileState(files);
			primeThumbnails(files);
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : 'Failed to list bucket objects.';
		} finally {
			loading = false;
			loadingMore = false;
		}
	}

	async function navigateTo(nextPrefix: string): Promise<void> {
		prefix = nextPrefix;
		continuationToken = null;
		await fetchObjects();
	}

	function handleFileSelection(event: Event): void {
		const target = event.currentTarget as HTMLInputElement;
		selectedFiles = Array.from(target.files ?? []);
	}

	async function uploadFiles(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		errorMessage = '';
		statusMessage = '';

		if (selectedFiles.length === 0) {
			errorMessage = 'Select at least one file before uploading.';
			return;
		}

		uploading = true;
		try {
			const formData = new FormData();
			formData.append('prefix', prefix);

			for (const file of selectedFiles) {
				formData.append('files', file);
			}

			const response = await fetch('/api/upload', {
				method: 'POST',
				body: formData
			});

			const payload = (await response.json()) as { uploadedCount?: number; error?: string };
			if (!response.ok) {
				throw new Error(payload.error || 'Upload failed.');
			}

			const uploadedCount = payload.uploadedCount ?? selectedFiles.length;
			statusMessage = `Uploaded ${uploadedCount} file${uploadedCount === 1 ? '' : 's'} successfully.`;
			selectedFiles = [];

			if (fileInput) {
				fileInput.value = '';
			}

			continuationToken = null;
			await fetchObjects();
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : 'Upload failed.';
		} finally {
			uploading = false;
		}
	}

	async function createFolder(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		errorMessage = '';
		statusMessage = '';

		if (!folderName.trim()) {
			errorMessage = 'Folder name cannot be empty.';
			return;
		}

		creatingFolder = true;
		try {
			const response = await fetch('/api/folder', {
				method: 'POST',
				headers: {
					'content-type': 'application/json'
				},
				body: JSON.stringify({
					parentPrefix: prefix,
					folderName
				})
			});

			const payload = (await response.json()) as { key?: string; error?: string };
			if (!response.ok) {
				throw new Error(payload.error || 'Failed to create folder.');
			}

			folderName = '';
			statusMessage = `Created folder: ${payload.key || 'new folder'}`;
			continuationToken = null;
			await fetchObjects();
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : 'Failed to create folder.';
		} finally {
			creatingFolder = false;
		}
	}

	async function deleteEntry(entryKey: string, isFolder: boolean): Promise<void> {
		errorMessage = '';
		statusMessage = '';

		const message = isFolder
			? `Delete "${entryKey}" and all nested objects?`
			: `Delete "${entryKey}"?`;

		if (!confirm(message)) {
			return;
		}

		deletingKey = entryKey;
		try {
			const response = await fetch('/api/objects', {
				method: 'DELETE',
				headers: {
					'content-type': 'application/json'
				},
				body: JSON.stringify({
					key: entryKey,
					recursive: isFolder
				})
			});

			const payload = (await response.json()) as { deletedCount?: number; error?: string };
			if (!response.ok) {
				throw new Error(payload.error || 'Delete failed.');
			}

			const deletedCount = payload.deletedCount ?? 1;
			statusMessage = `Deleted ${deletedCount} object${deletedCount === 1 ? '' : 's'}.`;
			continuationToken = null;
			await fetchObjects();
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : 'Delete failed.';
		} finally {
			deletingKey = '';
		}
	}

	async function openFile(file: FileEntry): Promise<void> {
		errorMessage = '';
		statusMessage = '';
		openingKeys = { ...openingKeys, [file.key]: true };

		try {
			const signedUrl = await requestObjectUrl(file.key);
			if (file.isImage) {
				openImagePreview(file, signedUrl);
			} else {
				downloadFile(signedUrl, file.name);
				statusMessage = `Downloading ${file.name}...`;
			}
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : 'Failed to open file.';
		} finally {
			openingKeys = { ...openingKeys, [file.key]: false };
		}
	}

	function formatBytes(size: number): string {
		if (size < 1024) {
			return `${size} B`;
		}

		const units = ['KB', 'MB', 'GB', 'TB'];
		let value = size / 1024;
		let index = 0;

		while (value >= 1024 && index < units.length - 1) {
			value /= 1024;
			index += 1;
		}

		return `${value.toFixed(1)} ${units[index]}`;
	}

	function formatDate(value: string | null): string {
		if (!value) {
			return 'n/a';
		}

		return new Intl.DateTimeFormat(undefined, {
			year: 'numeric',
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		}).format(new Date(value));
	}
</script>

<svelte:head>
	<title>S3 Bucket Workbench</title>
	<meta
		name="description"
		content="Simple SvelteKit app for browsing, filtering, uploading, and deleting AWS S3 objects."
	/>
	<link rel="preconnect" href="https://fonts.googleapis.com" />
	<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="anonymous" />
	<link
		href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500&display=swap"
		rel="stylesheet"
	/>
</svelte:head>

<svelte:window onkeydown={handleWindowKeydown} />

<main class="shell">
	<section class="panel hero">
		<p class="eyebrow">AWS S3 Admin Surface</p>
		<h1>Bucket Workbench</h1>
		<p>
			Browse object keys with folder-like navigation, upload one or many files, create folders, and
			clean up objects from one interface.
		</p>
	</section>

	<section class="panel nav-panel">
		<div class="path-row">
			<div>
				<p class="label">Current prefix</p>
				<p class="path">{prefix || '/'}</p>
			</div>
			<button class="ghost" onclick={() => fetchObjects()} disabled={loading || loadingMore}>
				{loading || loadingMore ? 'Refreshing...' : 'Refresh'}
			</button>
		</div>

		<nav class="crumbs" aria-label="Bucket breadcrumb">
			{#each breadcrumbs as crumb, index}
				<button
					type="button"
					class:active={index === breadcrumbs.length - 1}
					onclick={() => navigateTo(crumb.prefix)}
					disabled={loading || index === breadcrumbs.length - 1}
				>
					{crumb.label}
				</button>
			{/each}
		</nav>
	</section>

	<section class="panel actions">
		<form class="card" onsubmit={uploadFiles}>
			<h2>Upload files</h2>
			<p>Multi-file upload is enabled for the current prefix.</p>

			<label class="file-picker">
				<span>Select files</span>
				<input type="file" multiple bind:this={fileInput} onchange={handleFileSelection} />
			</label>

			{#if selectedFiles.length > 0}
				<p class="hint">
					{selectedFiles.length} file{selectedFiles.length === 1 ? '' : 's'} selected:
					{selectedFiles.slice(0, 3).map((file) => file.name).join(', ')}{selectedFiles.length > 3
						? ', ...'
						: ''}
				</p>
			{/if}

			<button type="submit" disabled={uploading || selectedFiles.length === 0}>
				{uploading ? 'Uploading...' : `Upload ${selectedFiles.length || ''} file${selectedFiles.length === 1 ? '' : 's'}`}
			</button>
		</form>

		<form class="card" onsubmit={createFolder}>
			<h2>Create folder</h2>
			<p>Create a folder marker at the current prefix.</p>

			<label>
				<span>Folder name</span>
				<input
					type="text"
					placeholder="media/2026"
					bind:value={folderName}
					disabled={creatingFolder}
				/>
			</label>

			<button type="submit" disabled={creatingFolder || !folderName.trim()}>
				{creatingFolder ? 'Creating...' : 'Create folder'}
			</button>
		</form>
	</section>

	<section class="panel list-panel">
		<div class="list-header">
			<div>
				<h2>Objects in view</h2>
				<p>{folders.length + files.length} item{folders.length + files.length === 1 ? '' : 's'} loaded</p>
			</div>

			<label class="search">
				<span>Filter keys</span>
				<input type="search" bind:value={search} placeholder="Search by object key" />
			</label>
		</div>

		{#if errorMessage}
			<p class="alert error">{errorMessage}</p>
		{/if}

		{#if statusMessage}
			<p class="alert ok">{statusMessage}</p>
		{/if}

		{#if loading}
			<p class="empty">Loading bucket contents...</p>
		{:else if filteredFolders.length === 0 && filteredFiles.length === 0}
			<p class="empty">No objects match this view yet.</p>
		{:else}
			<ul class="entries">
				{#each filteredFolders as folder}
					<li class="entry folder">
						<button type="button" class="entry-main" onclick={() => navigateTo(folder.key)}>
							<div class="thumb folder-thumb" aria-hidden="true">DIR</div>
							<span class="name" title={folder.key}>{folder.name}/</span>
							<span class="meta">Folder</span>
							<span class="meta">-</span>
						</button>
						<div class="entry-actions">
							<button
								type="button"
								class="danger small"
								onclick={() => deleteEntry(folder.key, true)}
								disabled={deletingKey === folder.key}
							>
								{deletingKey === folder.key ? 'Deleting...' : 'Delete'}
							</button>
						</div>
					</li>
				{/each}

				{#each filteredFiles as file}
					<li class="entry file">
						<button type="button" class="entry-main" onclick={() => openFile(file)}>
							<div class="thumb" aria-label={file.isImage ? 'Image thumbnail' : 'File thumbnail'}>
								{#if file.isImage}
									{#if thumbnailUrls[file.key] && !thumbnailFailed[file.key]}
										<img
											src={thumbnailUrls[file.key]}
											alt={`Thumbnail for ${file.name}`}
											loading="lazy"
											onerror={() => markThumbnailFailed(file.key)}
										/>
									{:else if thumbnailLoading[file.key]}
										<span class="thumb-label">Loading...</span>
									{:else}
										<span class="thumb-label">No preview</span>
									{/if}
								{:else}
									<span class="thumb-label">FILE</span>
								{/if}
							</div>
							<span class="name" title={file.key}>{file.name}</span>
							<span class="meta">{formatBytes(file.size)}</span>
							<span class="meta">{formatDate(file.lastModified)}</span>
						</button>
						<div class="entry-actions">
							<button
								type="button"
								class="ghost small"
								onclick={() => openFile(file)}
								disabled={openingKeys[file.key] || deletingKey === file.key}
							>
								{openingKeys[file.key] ? 'Opening...' : 'Open'}
							</button>
							<button
								type="button"
								class="danger small"
								onclick={() => deleteEntry(file.key, false)}
								disabled={deletingKey === file.key}
							>
								{deletingKey === file.key ? 'Deleting...' : 'Delete'}
							</button>
						</div>
					</li>
				{/each}
			</ul>
		{/if}

		{#if isTruncated}
			<div class="more-row">
				<button type="button" class="ghost" onclick={() => fetchObjects({ append: true })} disabled={loadingMore}>
					{loadingMore ? 'Loading more...' : 'Load more'}
				</button>
			</div>
		{/if}
	</section>
</main>

{#if previewOpen}
	<div class="preview-overlay" role="presentation" onclick={handlePreviewOverlayClick}>
		<div class="preview-modal" role="dialog" aria-modal="true" aria-label={`Preview: ${previewName}`}>
			<div class="preview-header">
				<p class="preview-title" title={previewName}>{previewName}</p>
				<button type="button" class="ghost small" onclick={closeImagePreview}>Close</button>
			</div>
			<div class="preview-body">
				{#if previewUrl}
					<img
						src={previewUrl}
						alt={`Preview of ${previewName}`}
						onload={handlePreviewLoaded}
						onerror={handlePreviewFailed}
					/>
				{/if}
				{#if previewLoading}
					<p class="preview-state">Loading preview...</p>
				{/if}
				{#if previewError}
					<p class="preview-state error">{previewError}</p>
				{/if}
			</div>
		</div>
	</div>
{/if}

<style>
	:global(body) {
		margin: 0;
		background:
			radial-gradient(circle at 10% 15%, rgb(255 196 128 / 0.28), transparent 30%),
			radial-gradient(circle at 85% 5%, rgb(123 175 255 / 0.28), transparent 32%),
			linear-gradient(160deg, #f8f4ef 0%, #eef2f9 100%);
		font-family: 'Space Grotesk', 'Trebuchet MS', sans-serif;
		color: #1f2738;
	}

	:global(*) {
		box-sizing: border-box;
	}

	.shell {
		--panel-bg: rgb(255 255 255 / 0.78);
		--panel-border: rgb(255 255 255 / 0.68);
		--text-subtle: #4f5a73;
		--accent: #1258c5;
		--accent-soft: #dce8ff;
		--danger: #b02a2a;
		max-width: 1100px;
		margin: 0 auto;
		padding: 2rem 1rem 3rem;
		display: grid;
		gap: 1rem;
	}

	.panel {
		background: var(--panel-bg);
		border: 1px solid var(--panel-border);
		backdrop-filter: blur(10px);
		border-radius: 18px;
		padding: 1.1rem;
		box-shadow: 0 14px 38px rgb(27 39 59 / 0.08);
	}

	.hero {
		animation: slide-in 0.45s ease;
	}

	.eyebrow {
		margin: 0;
		font-family: 'IBM Plex Mono', monospace;
		font-size: 0.77rem;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--accent);
	}

	h1 {
		margin: 0.3rem 0 0;
		font-size: clamp(1.7rem, 1.1rem + 2vw, 2.6rem);
		line-height: 1.08;
	}

	h2 {
		margin: 0;
		font-size: 1.15rem;
	}

	p {
		margin: 0.5rem 0 0;
		color: var(--text-subtle);
	}

	.path-row {
		display: flex;
		justify-content: space-between;
		align-items: end;
		gap: 0.8rem;
	}

	.label {
		font-family: 'IBM Plex Mono', monospace;
		font-size: 0.76rem;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		margin: 0;
		color: #64708b;
	}

	.path {
		font-family: 'IBM Plex Mono', monospace;
		font-size: 0.95rem;
		word-break: break-all;
		margin: 0.2rem 0 0;
	}

	.crumbs {
		display: flex;
		gap: 0.45rem;
		margin-top: 0.95rem;
		flex-wrap: wrap;
	}

	.crumbs button {
		border: 1px solid #d8e1f2;
		background: #fbfdff;
		color: #2f4268;
		padding: 0.35rem 0.65rem;
		border-radius: 999px;
		font-size: 0.86rem;
		cursor: pointer;
		transition: all 0.22s ease;
	}

	.crumbs button:hover:not(:disabled) {
		transform: translateY(-1px);
		background: #eef4ff;
	}

	.crumbs button:disabled {
		cursor: default;
		opacity: 0.66;
	}

	.crumbs button.active {
		background: var(--accent-soft);
		border-color: #b6ccf3;
		color: #133567;
		font-weight: 600;
	}

	.actions {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 1rem;
	}

	.card {
		background: rgb(255 255 255 / 0.76);
		border: 1px solid #e4e9f5;
		border-radius: 16px;
		padding: 0.95rem;
		display: grid;
		gap: 0.8rem;
	}

	label {
		display: grid;
		gap: 0.38rem;
		font-size: 0.84rem;
		color: #46506b;
	}

	input[type='search'],
	input[type='text'] {
		border: 1px solid #ced8ea;
		border-radius: 10px;
		padding: 0.55rem 0.68rem;
		font: inherit;
		outline: none;
		background: #fff;
	}

	input:focus {
		border-color: #8ea9dc;
		box-shadow: 0 0 0 3px rgb(88 129 214 / 0.15);
	}

	.file-picker {
		display: grid;
		gap: 0.5rem;
		font-size: 0.84rem;
	}

	input[type='file'] {
		font: inherit;
	}

	button {
		font: inherit;
		border: 0;
		background: linear-gradient(140deg, #1f67ce, #2f84eb);
		color: #fff;
		padding: 0.56rem 0.82rem;
		border-radius: 10px;
		cursor: pointer;
		transition: transform 0.2s ease, box-shadow 0.2s ease, opacity 0.2s ease;
	}

	button:hover:not(:disabled) {
		transform: translateY(-1px);
		box-shadow: 0 9px 20px rgb(24 90 185 / 0.22);
	}

	button:disabled {
		opacity: 0.56;
		cursor: default;
	}

	button.ghost {
		background: #eaf1ff;
		color: #19407d;
		border: 1px solid #bfd3f8;
	}

	button.danger {
		background: #ffe8e8;
		color: var(--danger);
		border: 1px solid #f4c6c6;
	}

	button.small {
		padding: 0.45rem 0.62rem;
		font-size: 0.84rem;
	}

	.hint {
		font-size: 0.82rem;
		font-family: 'IBM Plex Mono', monospace;
		line-height: 1.4;
	}

	.list-header {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		align-items: end;
		margin-bottom: 0.9rem;
	}

	.search {
		max-width: 320px;
		width: 100%;
	}

	.alert {
		padding: 0.62rem 0.78rem;
		border-radius: 10px;
		font-size: 0.9rem;
		margin: 0 0 0.7rem;
	}

	.alert.error {
		background: #ffeded;
		color: #892626;
		border: 1px solid #ffd2d2;
	}

	.alert.ok {
		background: #e8f6ef;
		color: #1b6541;
		border: 1px solid #caebd9;
	}

	.entries {
		list-style: none;
		padding: 0;
		margin: 0;
		display: grid;
		gap: 0.62rem;
	}

	.entry {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: 0.68rem;
		align-items: center;
		padding: 0.62rem 0.72rem;
		border-radius: 12px;
		border: 1px solid #e3e8f3;
		background: #fff;
		animation: item-rise 0.24s ease both;
	}

	.entry-main {
		display: grid;
		grid-template-columns: 60px minmax(180px, 1fr) 140px 180px;
		gap: 0.68rem;
		align-items: center;
		width: 100%;
		min-width: 0;
		border: 0;
		padding: 0;
		background: transparent;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}

	.entry-main:hover:not(:disabled) {
		transform: none;
		box-shadow: none;
	}

	.entry-main:focus-visible {
		outline: 2px solid #6a96df;
		outline-offset: 2px;
	}

	.entry.folder {
		background: linear-gradient(90deg, #ffffff, #f8fbff);
	}

	.thumb {
		width: 52px;
		height: 52px;
		border-radius: 10px;
		border: 1px solid #d8e2f2;
		background: #f4f8ff;
		display: grid;
		place-items: center;
		overflow: hidden;
	}

	.thumb img {
		width: 100%;
		height: 100%;
		display: block;
		object-fit: cover;
	}

	.folder-thumb {
		font-family: 'IBM Plex Mono', monospace;
		font-size: 0.74rem;
		font-weight: 600;
		color: #2c4f86;
	}

	.thumb-label {
		font-family: 'IBM Plex Mono', monospace;
		font-size: 0.68rem;
		color: #5b6d8f;
		text-transform: uppercase;
		text-align: center;
		padding: 0 0.2rem;
	}

	.name {
		font-weight: 600;
		color: #1d325a;
		text-align: left;
		background: transparent;
		border: 0;
		padding: 0;
		cursor: inherit;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.meta {
		font-family: 'IBM Plex Mono', monospace;
		font-size: 0.8rem;
		color: #5a6784;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.entry-actions {
		display: flex;
		justify-content: flex-end;
		gap: 0.42rem;
	}

	.empty {
		padding: 0.9rem;
		border-radius: 11px;
		background: #f4f7fd;
		border: 1px dashed #ccd8ef;
	}

	.more-row {
		margin-top: 1rem;
		display: flex;
		justify-content: center;
	}

	.preview-overlay {
		position: fixed;
		inset: 0;
		background: rgb(17 27 44 / 0.66);
		display: grid;
		place-items: center;
		padding: 1rem;
		z-index: 40;
	}

	.preview-modal {
		width: min(100%, 960px);
		max-height: calc(100vh - 2rem);
		display: grid;
		grid-template-rows: auto minmax(0, 1fr);
		background: #f8fbff;
		border: 1px solid #c7d6f1;
		border-radius: 14px;
		overflow: hidden;
		box-shadow: 0 20px 45px rgb(15 31 64 / 0.33);
	}

	.preview-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.7rem;
		padding: 0.7rem 0.85rem;
		background: linear-gradient(170deg, #f2f7ff, #e7f0ff);
		border-bottom: 1px solid #d2e0f8;
	}

	.preview-title {
		margin: 0;
		font-family: 'IBM Plex Mono', monospace;
		font-size: 0.82rem;
		color: #2a466f;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.preview-body {
		position: relative;
		min-height: 240px;
		background: #edf4ff;
		display: grid;
		place-items: center;
		padding: 0.6rem;
	}

	.preview-body img {
		max-width: 100%;
		max-height: calc(100vh - 10rem);
		display: block;
		border-radius: 9px;
		object-fit: contain;
	}

	.preview-state {
		position: absolute;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		margin: 0;
		padding: 0.45rem 0.7rem;
		border-radius: 8px;
		font-family: 'IBM Plex Mono', monospace;
		font-size: 0.78rem;
		background: rgb(243 248 255 / 0.95);
		border: 1px solid #c4d7f5;
		color: #2e4e7f;
	}

	.preview-state.error {
		background: #ffecec;
		border-color: #f5c6c6;
		color: #8f2929;
	}

	@keyframes slide-in {
		from {
			opacity: 0;
			transform: translateY(8px);
		}

		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@keyframes item-rise {
		from {
			opacity: 0;
			transform: translateY(4px);
		}

		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@media (max-width: 880px) {
		.actions {
			grid-template-columns: 1fr;
		}

		.list-header {
			flex-direction: column;
			align-items: stretch;
		}

		.search {
			max-width: none;
		}

		.entry {
			grid-template-columns: 1fr;
			gap: 0.45rem 0.6rem;
			align-items: start;
		}

		.entry-main {
			grid-template-columns: 52px 1fr;
			gap: 0.45rem 0.6rem;
			align-items: start;
		}

		.entry-main .thumb {
			grid-row: span 3;
		}

		.entry-main .meta {
			grid-column: 2;
		}

		.entry-actions {
			justify-content: flex-start;
		}
	}
</style>

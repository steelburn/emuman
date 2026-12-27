import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Disc3,
  DiscAlbum,
  Download,
  HardDrive,
  Info,
  Maximize2,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../../lib/api.js';
import { formatBytes, isoName } from '../../lib/format.js';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import {
  CopyButton,
  EmptyState,
  Field,
  Meter,
  Modal,
  Segmented,
  Select,
  Spinner,
  TaskProgress,
} from '../../components/ui.jsx';
import { newTaskClientId, useTaskProgress } from '../../hooks/useTaskProgress.js';

export default function VmDisks({ vm, detail, running, onChanged }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [disks, setDisks] = useState(detail?.disks || []);
  const [isos, setIsos] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const [resizeDisk, setResizeDisk] = useState(null);
  const [resizeSize, setResizeSize] = useState(0);
  const [newDisk, setNewDisk] = useState({ sizeGB: 20, bus: 'virtio' });
  const [diskSource, setDiskSource] = useState('blank');
  const [diskUrl, setDiskUrl] = useState('');
  const [existingPath, setExistingPath] = useState('');
  const [existingMode, setExistingMode] = useState('connect');
  const [urlTaskClientId, setUrlTaskClientId] = useState(null);
  const urlTask = useTaskProgress(urlTaskClientId, 'disk-download');
  const [uploadFile, setUploadFile] = useState(null);
  const [uploading, setUploading] = useState(null);
  const uploadXhrRef = useRef(null);
  const [isoChoice, setIsoChoice] = useState(vm.cdrom || '');
  const [bootFrom, setBootFrom] = useState(vm.bootFrom || 'disk');

  useEffect(() => {
    setDisks(detail?.disks || []);
  }, [detail?.disks]);

  useEffect(() => {
    return () => uploadXhrRef.current?.abort();
  }, []);

  const loadIsos = useCallback(async () => {
    try {
      const data = await api.get('/api/host/isos');
      setIsos(data.isos || []);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    loadIsos();
  }, [loadIsos]);

  useEffect(() => {
    setIsoChoice(vm.cdrom || '');
    setBootFrom(vm.bootFrom || 'disk');
  }, [vm.cdrom, vm.bootFrom]);

  const usedTotal = useMemo(() => disks.reduce((s, d) => s + (d.actualSize || 0), 0), [disks]);
  const virtualTotal = useMemo(() => disks.reduce((s, d) => s + (d.virtualSize || 0), 0), [disks]);

  const refreshAll = async () => {
    await onChanged?.();
    await loadIsos();
  };

  const openAddModal = () => {
    setNewDisk({ sizeGB: 20, bus: 'virtio' });
    setDiskSource('blank');
    setDiskUrl('');
    setExistingPath('');
    setExistingMode('connect');
    setUploadFile(null);
    setUploading(null);
    setAddOpen(true);
  };

  const cancelUpload = () => {
    uploadXhrRef.current?.abort();
    uploadXhrRef.current = null;
    setUploading(null);
  };

  const addDisk = async (e) => {
    e?.preventDefault?.();
    if (busy === 'add') return;
    setBusy('add');
    try {
      if (diskSource === 'upload') {
        if (!uploadFile) {
          toast.error('Choose a disk image file to upload');
          return;
        }
        setUploading({
          name: uploadFile.name,
          progress: 0,
          loaded: 0,
          total: uploadFile.size || 0,
          status: 'uploading',
        });
        const data = await new Promise((resolve, reject) => {
          const form = new FormData();
          form.append('file', uploadFile, uploadFile.name);
          const xhr = new XMLHttpRequest();
          uploadXhrRef.current = xhr;
          xhr.open('POST', `/api/vms/${vm.id}/disks/upload?bus=${encodeURIComponent(newDisk.bus)}`);
          xhr.withCredentials = true;
          xhr.upload.onprogress = (e) => {
            const total = e.lengthComputable ? e.total : uploadFile.size || 0;
            const progress = total ? Math.min(99, (e.loaded / total) * 100) : 0;
            setUploading({
              name: uploadFile.name,
              progress,
              loaded: e.loaded,
              total,
              status: 'uploading',
            });
          };
          xhr.upload.onload = () => {
            setUploading((prev) =>
              prev ? { ...prev, progress: 100, status: 'processing' } : prev,
            );
          };
          xhr.onload = () => {
            let payload = null;
            try {
              payload = JSON.parse(xhr.responseText);
            } catch {
              /* ignore */
            }
            if (xhr.status >= 200 && xhr.status < 300) {
              resolve(payload || {});
            } else {
              reject(new Error(payload?.error || `Upload failed (${xhr.status})`));
            }
          };
          xhr.onerror = () => reject(new Error('Network error while uploading'));
          xhr.onabort = () => {
            const err = new Error('Upload cancelled');
            err.cancelled = true;
            reject(err);
          };
          xhr.send(form);
        });
        toast.success(`Uploaded disk image and attached it as ${newDisk.bus}`, {
          title: data?.disk?.format ? `Detected ${data.disk.format} image` : undefined,
        });
        setAddOpen(false);
        setUploadFile(null);
        setUploading(null);
        await onChanged?.();
        setTimeout(onChanged, 900);
        return;
      }
      if (diskSource === 'existing') {
        const imagePath = existingPath.trim();
        if (!imagePath) {
          toast.error('Enter the path to an existing disk image on the host');
          return;
        }
        await api.post(`/api/vms/${vm.id}/disks/existing`, {
          path: imagePath,
          mode: existingMode,
          bus: newDisk.bus,
        });
        toast.success(
          existingMode === 'import'
            ? `Imported disk image as ${newDisk.bus}`
            : `Connected existing disk as ${newDisk.bus}`,
        );
        setAddOpen(false);
        setExistingPath('');
        await onChanged?.();
        setTimeout(onChanged, 900);
        return;
      }
      if (diskSource === 'url') {
        const url = diskUrl.trim();
        if (!/^https?:\/\//i.test(url)) {
          toast.error('Enter an http:// or https:// URL');
          return;
        }
        const clientId = newTaskClientId();
        setUrlTaskClientId(clientId);
        await api.post(`/api/vms/${vm.id}/disks/url`, {
          url,
          bus: newDisk.bus,
          clientId,
        });
        toast.success(`Downloaded disk image and attached it as ${newDisk.bus}`);
        setAddOpen(false);
        setDiskUrl('');
        await onChanged?.();
        setTimeout(onChanged, 900);
        return;
      }
      await api.post(`/api/vms/${vm.id}/disks`, {
        sizeGB: Number(newDisk.sizeGB),
        bus: newDisk.bus,
      });
      toast.success(`Added a ${newDisk.sizeGB} GB ${newDisk.bus} disk`);
      setAddOpen(false);
      await onChanged?.();
      setTimeout(onChanged, 900);
    } catch (err) {
      if (diskSource === 'upload' && err.cancelled) {
        setUploading(null);
        return;
      }
      if (diskSource === 'upload') {
        setUploading((prev) =>
          prev ? { ...prev, status: 'error', message: err.message } : prev,
        );
      }
      toast.error(err.message, {
        title:
          diskSource === 'url'
            ? 'Could not download disk'
            : diskSource === 'existing'
              ? existingMode === 'import'
                ? 'Could not import disk'
                : 'Could not connect disk'
              : diskSource === 'upload'
                ? 'Could not upload disk'
                : 'Could not add disk',
      });
    } finally {
      uploadXhrRef.current = null;
      setBusy(null);
      setUrlTaskClientId(null);
    }
  };

  const removeDisk = async (disk) => {
    const message = disk.external
      ? running
        ? 'Detach this directly connected disk from the running machine. The original file is not copied or deleted.'
        : `Detach this directly connected disk from the machine. The original file at ${disk.externalPath || disk.path} will not be deleted.`
      : running
        ? 'Detach this disk from the running machine and delete the qcow2 file. Data on the disk will be lost.'
        : 'Detach this disk and delete its qcow2 file from the host. Data will be lost.';
    const ok = await confirm({
      title: `${disk.external ? 'Detach' : 'Remove'} ${disk.file}?`,
      message,
      confirmLabel: disk.external ? 'Detach disk' : 'Remove disk',
      danger: true,
    });
    if (!ok) return;
    if (running) {
      toast.error('Stop the machine before removing a disk');
      return;
    }
    setBusy(`remove:${disk.id}`);
    try {
      await api.del(`/api/vms/${vm.id}/disks/${disk.id}`);
      toast.success(`${disk.file} ${disk.external ? 'detached' : 'removed'}`);
      await refreshAll();
    } catch (err) {
      toast.error(err.message, { title: 'Remove failed' });
    } finally {
      setBusy(null);
    }
  };

  const resize = async (e) => {
    e.preventDefault();
    if (!resizeDisk) return;
    setBusy(`resize:${resizeDisk.id}`);
    try {
      await api.post(`/api/vms/${vm.id}/disks/${resizeDisk.id}/resize`, {
        sizeGB: Number(resizeSize),
      });
      toast.success(`${resizeDisk.file} resized to ${resizeSize} GB`, {
        title: 'Grow the filesystem inside the guest',
      });
      setResizeDisk(null);
      await onChanged?.();
    } catch (err) {
      toast.error(err.message, { title: 'Resize failed' });
    } finally {
      setBusy(null);
    }
  };

  const attachIso = async (value) => {
    setBusy('iso');
    try {
      await api.patch(`/api/vms/${vm.id}`, { cdrom: value || null });
      setIsoChoice(value);
      toast.success(value ? `Attached ${isoName(value)}` : 'ISO detached');
      await onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  };

  const saveBoot = async (value) => {
    setBusy('boot');
    try {
      await api.patch(`/api/vms/${vm.id}`, { bootFrom: value });
      setBootFrom(value);
      toast.success('Boot order updated');
      await onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="detail-side" style={{ gap: 16 }}>
      <div className="card">
        <div className="card-head">
          <span className="card-title-icon">
            <HardDrive size={15} />
          </span>
          <h3>Virtual disks</h3>
          <span className="muted">
            {formatBytes(usedTotal)} / {formatBytes(virtualTotal)}
          </span>
          <div className="card-head-actions">
            <button className="btn btn-sm btn-ghost" onClick={refreshAll} disabled={loading}>
              <RefreshCw size={13} /> Refresh
            </button>
            <button className="btn btn-sm btn-primary" onClick={openAddModal}>
              <Plus size={13} /> Add disk
            </button>
          </div>
        </div>
        {disks.length === 0 ? (
          <EmptyState
            compact
            icon={<Disc3 size={20} />}
            title="No disks attached"
            description="Add a qcow2 disk to install an operating system."
          />
        ) : (
          disks.map((disk) => (
            <div className="disk-row" key={disk.id}>
              <span className="disk-icon">
                <Disc3 size={16} />
              </span>
              <div className="disk-main">
                <div className="disk-title">
                  {disk.file}
                  <span className="badge accent">{disk.bus}</span>
                  <span className="badge">{disk.format || 'qcow2'}</span>
                  {disk.external && <span className="badge blue">direct</span>}
                  {disk.importedFrom && <span className="badge">imported</span>}
                  {disk.uploadedFrom && <span className="badge">uploaded</span>}
                  {disk.boot && <span className="badge blue">boot</span>}
                </div>
                <div className="disk-sub">
                  {formatBytes(disk.actualSize || 0)} on disk · {formatBytes(disk.virtualSize || 0)} virtual
                  {disk.snapshots ? ` · ${disk.snapshots} snapshot(s)` : ''}
                </div>
                <div className="mt-8">
                  <Meter value={disk.actualSize || 0} max={disk.virtualSize || 1} thin tone="blue" />
                </div>
                {disk.path && (
                  <div className="mt-8 flex items-center gap-6">
                    <span className="tiny muted-2 mono truncate" style={{ maxWidth: 520 }}>
                      {disk.path}
                    </span>
                    <CopyButton value={disk.path} label="" />
                  </div>
                )}
              </div>
              <div className="flex items-center gap-4" style={{ alignSelf: 'center' }}>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setResizeDisk(disk);
                    setResizeSize(Math.max(disk.sizeGB || 1, Math.ceil((disk.virtualSize || 0) / 1024 ** 3)));
                  }}
                  title="Resize disk"
                >
                  <Maximize2 size={12} /> Resize
                </button>
                <button
                  className="icon-btn"
                  onClick={() => removeDisk(disk)}
                  disabled={Boolean(busy) || running}
                  title={running ? 'Stop the VM to remove disks' : 'Remove disk'}
                >
                  {busy === `remove:${disk.id}` ? <Spinner size={13} /> : <Trash2 size={14} />}
                </button>
              </div>
            </div>
          ))
        )}
        <div className="card-body" style={{ borderTop: '1px solid var(--border-soft)', paddingTop: 12 }}>
          <div className="console-hint" style={{ border: 'none', padding: 0, background: 'transparent' }}>
            <Info size={14} />
            <span>
              New disks are qcow2 on the host storage pool. While the machine runs, virtio disks can
              be hot-plugged; SATA changes need a power cycle.
            </span>
          </div>
        </div>
      </div>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head">
            <span className="card-title-icon">
              <DiscAlbum size={15} />
            </span>
            <h3>Installation ISO</h3>
            <div className="card-head-actions">
              <button className="btn btn-sm btn-ghost" onClick={loadIsos}>
                <RefreshCw size={12} />
              </button>
            </div>
          </div>
          <div className="card-body form-stack">
            <Field
              label="Attached medium"
              hint={running ? 'Changing media takes effect after the next boot.' : undefined}
            >
              <Select
                value={isoChoice}
                onChange={(value) => {
                  setIsoChoice(value);
                  attachIso(value);
                }}
                placeholder="No ISO attached"
                options={isos.map((iso) => ({ value: iso.path, label: `${iso.name} · ${formatBytes(iso.size)}` }))}
                disabled={busy === 'iso'}
              />
            </Field>
            <div className="flex items-center gap-8">
              <span className="small text-soft truncate" style={{ flex: 1 }}>
                {vm.cdrom ? isoName(vm.cdrom) : 'No installation media'}
              </span>
              {vm.cdrom && (
                <button className="btn btn-sm btn-ghost" onClick={() => attachIso(null)} disabled={busy === 'iso'}>
                  Detach
                </button>
              )}
            </div>
            <Field label="Boot order" hint="Use CD-ROM for the installer, then switch back to disk.">
              <Segmented
                value={bootFrom}
                onChange={saveBoot}
                options={[
                  { value: 'disk', label: 'Disk first' },
                  { value: 'cdrom', label: 'CD-ROM first' },
                ]}
              />
            </Field>
            {isos.length === 0 && (
              <div className="tiny muted-2">
                No ISOs in the library. Upload images from the Storage page.
              </div>
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <span className="card-title-icon">
              <Check size={15} />
            </span>
            <h3>Storage footprint</h3>
          </div>
          <div className="card-body">
            <div className="data-row">
              <span className="data-label">Provisioned</span>
              <span className="data-value mono">{formatBytes(virtualTotal)}</span>
            </div>
            <div className="data-row">
              <span className="data-label">On disk</span>
              <span className="data-value mono">{formatBytes(usedTotal)}</span>
            </div>
            <div className="data-row">
              <span className="data-label">Disk count</span>
              <span className="data-value mono">{disks.length}</span>
            </div>
            <div className="data-row">
              <span className="data-label">Bus</span>
              <span className="data-value mono">{disks.map((d) => d.bus).join(', ') || '—'}</span>
            </div>
            <div className="mt-12">
              <Meter
                value={usedTotal}
                max={virtualTotal || 1}
                label="Thin provisioning"
                right={`${virtualTotal ? Math.round((usedTotal / virtualTotal) * 100) : 0}%`}
              />
            </div>
            <div className="console-hint mt-16">
              <Info size={14} />
              <span>
                qcow2 images grow on demand up to their virtual size. Resizing a disk does not grow
                the guest filesystem — do that inside the VM.
              </span>
            </div>
          </div>
        </div>
      </div>

      {addOpen && (
        <Modal
          title="Add virtual disk"
          subtitle={
            diskSource === 'upload'
              ? `Upload a disk image into ${vm.name}'s data directory and attach it.`
              : diskSource === 'url'
                ? `Download a disk image into ${vm.name} and attach it.`
                : diskSource === 'existing'
                  ? existingMode === 'import'
                    ? `Copy an existing disk image into ${vm.name}'s data directory and attach it.`
                    : `Connect an existing disk image in place to ${vm.name}.`
                  : `Attach a new qcow2 volume to ${vm.name}.`
          }
          icon={<Plus size={17} />}
          onClose={() => {
            if (busy !== 'add') setAddOpen(false);
          }}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setAddOpen(false)} disabled={busy === 'add'}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                onClick={addDisk}
                disabled={
                  busy === 'add' ||
                  (diskSource === 'url' && !diskUrl.trim()) ||
                  (diskSource === 'existing' && !existingPath.trim()) ||
                  (diskSource === 'upload' && !uploadFile)
                }
              >
                {busy === 'add' ? (
                  <Spinner size={14} />
                ) : diskSource === 'url' ? (
                  <Download size={14} />
                ) : diskSource === 'existing' ? (
                  <HardDrive size={14} />
                ) : diskSource === 'upload' ? (
                  <Upload size={14} />
                ) : (
                  <Plus size={14} />
                )}{' '}
                {diskSource === 'upload'
                  ? uploading?.status === 'processing'
                    ? 'Processing…'
                    : 'Upload & attach'
                  : diskSource === 'url'
                    ? 'Download & attach'
                    : diskSource === 'existing'
                      ? existingMode === 'import'
                        ? 'Import & attach'
                        : 'Connect disk'
                      : 'Create disk'}
              </button>
            </>
          }
        >
          <form className="form-stack" onSubmit={addDisk}>
            <Segmented
              size="sm"
              value={diskSource}
              onChange={setDiskSource}
              options={[
                { value: 'blank', label: 'New blank disk', icon: <Plus size={12} /> },
                { value: 'upload', label: 'Upload file', icon: <Upload size={12} /> },
                { value: 'url', label: 'Download from URL', icon: <Download size={12} /> },
                { value: 'existing', label: 'Existing disk', icon: <HardDrive size={12} /> },
              ]}
            />
            {diskSource === 'upload' ? (
              <>
                <Field
                  label="Disk image file"
                  hint="qcow2, raw/img, vmdk, vdi, vhdx, vpc or qed — up to 64 GB. The format is detected automatically."
                  required
                >
                  <input
                    className="input"
                    type="file"
                    accept=".qcow2,.raw,.img,.vmdk,.vdi,.vhdx,.vpc,.qed"
                    onChange={(e) => {
                      setUploadFile(e.target.files?.[0] || null);
                      setUploading(null);
                    }}
                    disabled={busy === 'add'}
                  />
                </Field>
                {uploadFile && !uploading && (
                  <div className="tiny muted-2">
                    {uploadFile.name} · {formatBytes(uploadFile.size)}
                  </div>
                )}
                <Field label="Bus" hint={running ? 'Only virtio supports hot-plug' : undefined}>
                  <Select
                    value={newDisk.bus}
                    onChange={(bus) => setNewDisk((d) => ({ ...d, bus }))}
                    options={[
                      { value: 'virtio', label: 'VirtIO (recommended)' },
                      { value: 'sata', label: 'SATA / AHCI' },
                    ]}
                    disabled={running || busy === 'add'}
                  />
                </Field>
                {uploading && (
                  <div className="upload-progress">
                    <div className="lbl">
                      <span className="truncate" style={{ maxWidth: 420 }}>
                        {uploading.name}
                      </span>
                      <span className="mono">
                        {uploading.status === 'uploading'
                          ? `${uploading.progress.toFixed(0)}%`
                          : uploading.status === 'processing'
                            ? 'processing…'
                            : uploading.status === 'error'
                              ? uploading.message || 'failed'
                              : 'uploaded'}
                      </span>
                    </div>
                    <Meter
                      value={uploading.progress}
                      max={100}
                      thin
                      tone={uploading.status === 'error' ? 'danger' : 'blue'}
                    />
                    {uploading.total > 0 && (
                      <div className="tiny muted-2 mt-8">
                        {formatBytes(uploading.loaded || 0)} / {formatBytes(uploading.total)}
                      </div>
                    )}
                    {uploading.status === 'uploading' && (
                      <button type="button" className="link-btn danger mt-8" onClick={cancelUpload}>
                        Cancel upload
                      </button>
                    )}
                  </div>
                )}
                <div className="console-hint">
                  <Info size={14} />
                  <span>
                    {running
                      ? 'The uploaded image is hot-plugged into the running machine as a virtio disk.'
                      : 'The image is uploaded into the VM directory and attached. Disk size and format are detected automatically.'}
                  </span>
                </div>
              </>
            ) : diskSource === 'url' ? (
              <>
                <Field
                  label="Disk image URL"
                  hint="Direct http:// or https:// link to a qcow2, raw, vmdk, vdi or vhdx image"
                  required
                >
                  <input
                    className="input"
                    type="url"
                    value={diskUrl}
                    onChange={(e) => setDiskUrl(e.target.value)}
                    placeholder="https://example.com/cloud-image.qcow2"
                    disabled={busy === 'add'}
                    autoFocus
                  />
                </Field>
                <Field label="Bus" hint={running ? 'Only virtio supports hot-plug' : undefined}>
                  <Select
                    value={newDisk.bus}
                    onChange={(bus) => setNewDisk((d) => ({ ...d, bus }))}
                    options={[
                      { value: 'virtio', label: 'VirtIO (recommended)' },
                      { value: 'sata', label: 'SATA / AHCI' },
                    ]}
                    disabled={running || busy === 'add'}
                  />
                </Field>
                {busy === 'add' && (
                  <TaskProgress task={urlTask} label="Starting disk download…" />
                )}
                <div className="console-hint">
                  <Info size={14} />
                  <span>
                    {running
                      ? 'The downloaded image is hot-plugged into the running machine as a virtio disk.'
                      : 'The image is downloaded into the VM directory and attached. Disk size and format are detected automatically.'}
                  </span>
                </div>
              </>
            ) : diskSource === 'existing' ? (
              <>
                <Field
                  label="Disk image path on host"
                  hint="Absolute path to a qcow2, raw, vmdk, vdi or vhdx image on the server"
                  required
                >
                  <input
                    className="input"
                    type="text"
                    value={existingPath}
                    onChange={(e) => setExistingPath(e.target.value)}
                    placeholder="/var/lib/vms/old-disk.qcow2"
                    disabled={busy === 'add'}
                    autoFocus
                  />
                </Field>
                <Field label="Attachment mode">
                  <Segmented
                    size="sm"
                    value={existingMode}
                    onChange={setExistingMode}
                    options={[
                      { value: 'connect', label: 'Connect directly' },
                      { value: 'import', label: 'Import (copy)' },
                    ]}
                  />
                </Field>
                <Field label="Bus" hint={running ? 'Only virtio supports hot-plug' : undefined}>
                  <Select
                    value={newDisk.bus}
                    onChange={(bus) => setNewDisk((d) => ({ ...d, bus }))}
                    options={[
                      { value: 'virtio', label: 'VirtIO (recommended)' },
                      { value: 'sata', label: 'SATA / AHCI' },
                    ]}
                    disabled={running || busy === 'add'}
                  />
                </Field>
                <div className="console-hint">
                  <Info size={14} />
                  <span>
                    {existingMode === 'import'
                      ? `The image is copied into ${vm.name}'s data directory and attached. The original file stays untouched.`
                      : 'The image is used in place at its current location. It is not copied, and detaching will not delete the original file.'}
                    {running ? ' The disk is hot-plugged as a virtio device.' : ''}
                  </span>
                </div>
              </>
            ) : (
              <>
                <div className="form-grid">
                  <Field label="Size" hint="GiB, thin-provisioned">
                    <div className="number-inline">
                      <input
                        className="input"
                        type="number"
                        min={1}
                        max={16384}
                        value={newDisk.sizeGB}
                        onChange={(e) => setNewDisk((d) => ({ ...d, sizeGB: e.target.value }))}
                      />
                      <span className="muted-2 small">GB</span>
                    </div>
                  </Field>
                  <Field label="Bus" hint={running ? 'Only virtio supports hot-plug' : undefined}>
                    <Select
                      value={newDisk.bus}
                      onChange={(bus) => setNewDisk((d) => ({ ...d, bus }))}
                      options={[
                        { value: 'virtio', label: 'VirtIO (recommended)' },
                        { value: 'sata', label: 'SATA / AHCI' },
                      ]}
                      disabled={running}
                    />
                  </Field>
                </div>
                <div className="console-hint">
                  <Info size={14} />
                  <span>
                    {running
                      ? 'The disk will be created and hot-plugged into the running machine.'
                      : 'The disk is created immediately and attached on the next boot.'}
                  </span>
                </div>
              </>
            )}
          </form>
        </Modal>
      )}

      {resizeDisk && (
        <Modal
          title={`Resize ${resizeDisk.file}`}
          subtitle="Disks can only be grown, never shrunk. The guest filesystem must be expanded separately."
          icon={<Maximize2 size={17} />}
          onClose={() => setResizeDisk(null)}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setResizeDisk(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={resize} disabled={busy === `resize:${resizeDisk.id}`}>
                {busy === `resize:${resizeDisk.id}` ? <Spinner size={14} /> : <Maximize2 size={14} />} Resize
              </button>
            </>
          }
        >
          <form className="form-stack" onSubmit={resize}>
            <Field
              label="New size (GB)"
              hint={`Current virtual size: ${formatBytes(resizeDisk.virtualSize || 0)}`}
            >
              <div className="number-inline">
                <input
                  className="input"
                  type="number"
                  min={Math.max(1, Math.ceil((resizeDisk.virtualSize || 0) / 1024 ** 3))}
                  value={resizeSize}
                  onChange={(e) => setResizeSize(e.target.value)}
                />
                <span className="muted-2 small">GB</span>
              </div>
            </Field>
          </form>
        </Modal>
      )}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Archive,
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowUpWideNarrow,
  ChevronRight,
  Copy,
  Database,
  Eye,
  FileText,
  Folder,
  HardDrive,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  Shrink,
  Trash2,
  Undo2,
  UserPlus,
  Users,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useUserRole } from "@/hooks/useUserRole";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AdminPanel } from "@/components/AdminPanel";
import { FilePreview } from "@/components/FilePreview";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import type { FileItem } from "@/components/FileManager";
import { formatFileSize } from "@/lib/fileUtils";
import {
  canReplaceWithCompressedSize,
  groupDuplicateFiles,
  profileLabel,
  searchAdminFiles,
  sortFilesBySize,
  sortProfiles,
  totalDuplicateWaste,
} from "@/lib/adminUtils";
import { clampTargetKb, resizeImageBlob, resizePdfBlob, bytesToKb } from "@/lib/resizeDownload";
import { getFileExtension } from "@/lib/fileUtils";
import { toast } from "sonner";
import { useConfirmDelete } from "@/components/ConfirmDeleteDialog";

interface Profile {
  id: string;
  email: string | null;
  username: string | null;
  display_name: string | null;
}

interface AdminFileRow {
  id: string;
  user_id: string;
  name: string;
  type: string;
  size: number;
  url: string;
  thumbnail: string | null;
  drive_link: string | null;
  drive_folder_link: string | null;
  folder_name: string | null;
  created_at: string;
  deleted_at: string | null;
}

interface AdminShareRow {
  file_id: string;
  shared_with_user_id: string;
}

const toFileItem = (row: AdminFileRow): FileItem => ({
  id: row.id,
  user_id: row.user_id,
  name: row.name,
  type: row.type,
  size: row.size,
  uploadedAt: new Date(row.created_at).toISOString().split("T")[0],
  url: row.drive_folder_link ?? row.drive_link ?? row.url,
  thumbnail: row.thumbnail ?? undefined,
  drive_link: row.drive_link ?? undefined,
  drive_folder_link: row.drive_folder_link ?? undefined,
  folder_name: row.folder_name ?? undefined,
});

const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(2)} MB`;

const fetchAllPages = async <T,>(
  fetchPage: (from: number, to: number) => PromiseLike<{
    data: T[] | null;
    error: { message: string } | null;
  }>,
): Promise<{ data: T[] | null; error: { message: string } | null }> => {
  const allRows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await fetchPage(from, from + 999);
    if (error) return { data: null, error };
    const page = data ?? [];
    allRows.push(...page);
    if (page.length < 1000) return { data: allRows, error: null };
  }
};

const Admin = () => {
  const { isAdmin, loading: roleLoading, userId } = useUserRole();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [rows, setRows] = useState<AdminFileRow[]>([]);
  const [shares, setShares] = useState<AdminShareRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [openUserId, setOpenUserId] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<FileItem | null>(null);
  const [showDelete, setShowDelete] = useState(false);
  const [fileSearch, setFileSearch] = useState("");
  const [allFileSearch, setAllFileSearch] = useState("");
  const [fileSortDirection, setFileSortDirection] = useState<"asc" | "desc">("desc");
  const [compressingFileIds, setCompressingFileIds] = useState<Set<string>>(() => new Set());
  const [compressionMessages, setCompressionMessages] = useState<Map<string, string>>(() => new Map());
  const [compressionTargets, setCompressionTargets] = useState<Record<string, string>>({});
  const [pendingCompression, setPendingCompression] = useState<AdminFileRow | null>(null);
  const [previewFile, setPreviewFile] = useState<AdminFileRow | null>(null);
  const [createUserForm, setCreateUserForm] = useState({
    email: "",
    username: "",
    password: "",
    displayName: "",
  });
  const [creatingUser, setCreatingUser] = useState(false);
  const [passwordResetProfile, setPasswordResetProfile] = useState<Profile | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [resettingUserPassword, setResettingUserPassword] = useState(false);
  const { confirmDelete, dialog: deleteDialog } = useConfirmDelete({ allowSkip: true });
  const [trashRows, setTrashRows] = useState<AdminFileRow[]>([]);
  const [viewMode, setViewMode] = useState<"users" | "allfiles" | "trash" | "duplicates">("users");

  const load = useCallback(async (showLoading = true) => {
    if (showLoading) setLoading(true);
    const fileColumns =
      "id, user_id, name, type, size, url, thumbnail, drive_link, drive_folder_link, folder_name, created_at, deleted_at";
    const [profilesRes, filesRes, trashRes, sharesRes] = await Promise.all([
      fetchAllPages<Profile>((from, to) =>
        supabase.from("profiles").select("id, email, username, display_name").range(from, to),
      ),
      fetchAllPages<AdminFileRow>((from, to) =>
        supabase
          .from("files")
          .select(fileColumns)
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .range(from, to),
      ),
      fetchAllPages<AdminFileRow>((from, to) =>
        supabase
          .from("files")
          .select(fileColumns)
          .not("deleted_at", "is", null)
          .order("deleted_at", { ascending: false })
          .range(from, to),
      ),
      fetchAllPages<AdminShareRow>((from, to) =>
        supabase.from("file_user_shares").select("file_id, shared_with_user_id").range(from, to),
      ),
    ]);

    if (profilesRes.error) toast.error(profilesRes.error.message);
    if (filesRes.error) toast.error(filesRes.error.message);
    if (trashRes.error) toast.error(trashRes.error.message);
    if (sharesRes.error) toast.error(sharesRes.error.message);

    setProfiles(sortProfiles((profilesRes.data as Profile[]) ?? []));
    setRows((filesRes.data as AdminFileRow[]) ?? []);
    setTrashRows((trashRes.data as AdminFileRow[]) ?? []);
    setShares((sharesRes.data as AdminShareRow[]) ?? []);
    if (showLoading) setLoading(false);
  }, []);

  useEffect(() => {
    if (isAdmin) load();
  }, [isAdmin, load]);

  useEffect(() => {
    if (!isAdmin) return;

    const channel = supabase
      .channel("admin-file-updates")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "files" },
        () => load(false),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "file_user_shares" },
        () => load(false),
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [isAdmin, load]);

  const stats = useMemo(() => {
    const map = new Map<string, { count: number; bytes: number }>();
    rows.forEach((row) => {
      const entry = map.get(row.user_id) ?? { count: 0, bytes: 0 };
      entry.count += 1;
      entry.bytes += Number(row.size) || 0;
      map.set(row.user_id, entry);
    });
    shares.forEach((share) => {
      const row = rows.find((file) => file.id === share.file_id);
      if (!row) return;
      const entry = map.get(share.shared_with_user_id) ?? { count: 0, bytes: 0 };
      entry.count += 1;
      entry.bytes += Number(row.size) || 0;
      map.set(share.shared_with_user_id, entry);
    });
    return map;
  }, [rows, shares]);

  const visibleProfiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return profiles;
    return profiles.filter((p) =>
      [p.username, p.email, p.display_name].some((v) => v?.toLowerCase().includes(q)),
    );
  }, [profiles, search]);

  const openProfile = profiles.find((p) => p.id === openUserId) ?? null;
  const openFiles = useMemo(
    () =>
      openUserId
        ? rows.filter(
            (row) =>
              row.user_id === openUserId ||
              shares.some(
                (share) => share.file_id === row.id && share.shared_with_user_id === openUserId,
              ),
          )
        : [],
    [rows, shares, openUserId],
  );
  const visibleOpenFiles = useMemo(() => {
    const query = fileSearch.trim().toLowerCase();
    if (!query) return openFiles;
    return openFiles.filter((row) => `${row.name} ${row.type}`.toLowerCase().includes(query));
  }, [fileSearch, openFiles]);

  const totalBytes = rows.reduce((sum, r) => sum + (Number(r.size) || 0), 0);

  const visibleAllFiles = useMemo(
    () => sortFilesBySize(searchAdminFiles(rows, profiles, allFileSearch), fileSortDirection),
    [rows, profiles, allFileSearch, fileSortDirection],
  );

  const canCompressFile = (row: AdminFileRow) => {
    const extension = getFileExtension(row.name);
    return extension === "pdf" || ["jpg", "jpeg", "png", "webp"].includes(extension);
  };

  const updateCompressionMessage = (fileId: string, message: string) => {
    setCompressionMessages((current) => new Map(current).set(fileId, message));
  };

  const defaultCompressionTargetKb = (sizeBytes: number) =>
    Math.max(1, Math.floor(bytesToKb(sizeBytes) * 0.85));

  const compressionTargetKbFor = (row: AdminFileRow) => {
    const entered = Number(compressionTargets[row.id]);
    return Number.isFinite(entered) && entered > 0
      ? clampTargetKb(entered)
      : defaultCompressionTargetKb(row.size);
  };

  const compressAndReplace = async (row: AdminFileRow, requestedTargetKb: number) => {
    if (compressingFileIds.has(row.id)) return;
    setCompressingFileIds((current) => new Set(current).add(row.id));
    updateCompressionMessage(row.id, "Loading original file…");
    let uploadedPath: string | null = null;
    let bucketName = "files";

    try {
      const extension = getFileExtension(row.name);
      const isPdf = extension === "pdf";
      const isImage = ["jpg", "jpeg", "png", "webp"].includes(extension);
      if (!isPdf && !isImage) throw new Error("Only PDF, JPG, PNG, and WebP files can be compressed.");

      const { data: metadata, error: metadataError } = await supabase
        .from("files")
        .select("file_path, bucket_name")
        .eq("id", row.id)
        .maybeSingle();
      if (metadataError) throw metadataError;
      if (!metadata?.file_path || /^https?:/i.test(metadata.file_path) || metadata.bucket_name !== "files") {
        throw new Error("This item is not a stored file and cannot be compressed here.");
      }
      bucketName = metadata.bucket_name;

      const { data: original, error: downloadError } = await supabase.storage
        .from(bucketName)
        .download(metadata.file_path);
      if (downloadError || !original) throw downloadError ?? new Error("Could not load the original file.");

      const targetKb = clampTargetKb(requestedTargetKb);
      updateCompressionMessage(row.id, "Compressing file…");
      const onProgress = (message: string) => updateCompressionMessage(row.id, message);
      const compressed = isPdf
        ? await resizePdfBlob(new Uint8Array(await original.arrayBuffer()), targetKb, onProgress)
        : await resizeImageBlob(original, targetKb, onProgress);
      if (compressed.size > targetKb * 1024) {
        throw new Error(`Could not reduce this file to ${targetKb} KB. The original was kept.`);
      }
      if (!canReplaceWithCompressedSize(original.size, compressed.size)) {
        throw new Error("This file cannot be made smaller without reducing quality further.");
      }

      updateCompressionMessage(row.id, "Saving compressed copy…");
      const extensionForMime: Record<string, string> = {
        "application/pdf": ".pdf",
        "image/jpeg": ".jpg",
        "image/png": ".png",
      };
      const nextExtension = extensionForMime[compressed.type] ?? `.${getFileExtension(row.name)}`;
      const oldExtension = /\.[^/.]+$/.exec(metadata.file_path)?.[0] ?? "";
      const storageBase = oldExtension
        ? metadata.file_path.slice(0, -oldExtension.length)
        : metadata.file_path;
      uploadedPath = `${storageBase}.optimized-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${nextExtension}`;

      const { error: uploadError } = await supabase.storage
        .from(bucketName)
        .upload(uploadedPath, compressed, { contentType: compressed.type, upsert: false });
      if (uploadError) throw uploadError;

      const { data: publicData } = supabase.storage.from(bucketName).getPublicUrl(uploadedPath);
      const oldNameExtension = /\.[^/.]+$/.exec(row.name)?.[0] ?? "";
      const nextName = oldNameExtension
        ? `${row.name.slice(0, -oldNameExtension.length)}${nextExtension}`
        : `${row.name}${nextExtension}`;
      const { data: updated, error: updateError } = await supabase
        .from("files")
        .update({
          file_path: uploadedPath,
          bucket_name: bucketName,
          url: publicData.publicUrl,
          size: compressed.size,
          name: nextName,
          ...(isImage ? { thumbnail: publicData.publicUrl } : {}),
        })
        .eq("id", row.id)
        .select("id")
        .maybeSingle();

      if (updateError) throw updateError;
      if (!updated) throw new Error("The file record was not updated; the original remains unchanged.");

      const { error: oldFileError } = await supabase.storage.from(bucketName).remove([metadata.file_path]);
      if (oldFileError) {
        toast.warning("The compressed file replaced the original, but the old storage copy could not be removed.");
      } else {
        toast.success(`${nextName} compressed and replaced (${formatFileSize(compressed.size)}).`);
      }
      setRows((current) => current.map((file) => file.id === row.id
        ? { ...file, name: nextName, url: publicData.publicUrl, size: compressed.size, thumbnail: isImage ? publicData.publicUrl : file.thumbnail }
        : file));
    } catch (error) {
      if (uploadedPath) {
        const { error: cleanupError } = await supabase.storage.from(bucketName).remove([uploadedPath]);
        if (cleanupError) console.warn("Could not clean up an unused compressed copy:", cleanupError.message);
      }
      toast.error(error instanceof Error ? error.message : "Could not compress and replace this file.");
    } finally {
      setCompressingFileIds((current) => {
        const next = new Set(current);
        next.delete(row.id);
        return next;
      });
      setCompressionMessages((current) => {
        const next = new Map(current);
        next.delete(row.id);
        return next;
      });
    }
  };

  const duplicateGroups = useMemo(() => groupDuplicateFiles(rows), [rows]);
  const dupWaste = useMemo(() => totalDuplicateWaste(duplicateGroups), [duplicateGroups]);

  const ownerNameById = useMemo(
    () => new Map(profiles.map((p) => [p.id, profileLabel(p)])),
    [profiles],
  );

  const moveToTrash = async (fileId: string) => {
    const { error } = await supabase
      .from("files")
      .update({ deleted_at: new Date().toISOString() })
      .eq("id", fileId);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Moved to Trash");
    setSelectedFile((current) => (current?.id === fileId ? null : current));
    load();
  };

  const handleRestore = async (fileId: string) => {
    const { error } = await supabase.from("files").update({ deleted_at: null }).eq("id", fileId);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Restored from Trash");
    load();
  };

  const handleDeleteForever = async (fileId: string) => {
    const { data: meta } = await supabase
      .from("files")
      .select("file_path, bucket_name")
      .eq("id", fileId)
      .maybeSingle();
    const { data: deleted, error } = await supabase
      .from("files")
      .delete()
      .eq("id", fileId)
      .select("id");
    if (error) {
      toast.error(error.message);
      return;
    }
    if (!deleted || deleted.length === 0) {
      toast.error("Could not delete this file. You may not have permission.");
      return;
    }
    if (meta?.file_path && !/^https?:/i.test(meta.file_path)) {
      const { error: storageError } = await supabase.storage
        .from(meta.bucket_name || "files")
        .remove([meta.file_path]);
      if (storageError) console.warn("Storage cleanup failed:", storageError.message);
    }
    setSelectedFile((current) => (current?.id === fileId ? null : current));
    toast.success("Permanently deleted");
    load();
  };

  const handleCreateUser = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const email = createUserForm.email.trim();
    const username = createUserForm.username.trim();
    const password = createUserForm.password;
    const displayName = createUserForm.displayName.trim();

    if (!email || !username || !password) {
      toast.error("Email, username, and password are required.");
      return;
    }

    setCreatingUser(true);

    try {
      const { data, error } = await supabase.functions.invoke("create-user", {
        body: {
          email,
          username,
          password,
          display_name: displayName || undefined,
        },
      });

      if (error) throw error;

      const createdUser = data?.user;
      toast.success(createdUser?.email ? `Created user ${createdUser.email}` : "User created");
      setCreateUserForm({ email: "", username: "", password: "", displayName: "" });
      await load();
    } catch (error) {
      // Edge Functions return their useful validation/admin error in the
      // response body.  `FunctionsHttpError.message` only says that the
      // endpoint returned a non-2xx status, which hides the actual cause.
      let message = "Unable to create user.";
      if (error instanceof Error) {
        message = error.message;
        const context = (error as Error & { context?: Response }).context;
        if (context instanceof Response) {
          const body = await context.clone().json().catch(() => null);
          if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
            message = body.error;
          }
        }
      }
      toast.error(message);
    } finally {
      setCreatingUser(false);
    }
  };

  const closePasswordReset = () => {
    if (resettingUserPassword) return;
    setPasswordResetProfile(null);
    setNewPassword("");
    setConfirmNewPassword("");
  };

  const handleResetUserPassword = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const profile = passwordResetProfile;
    if (!profile) return;
    if (newPassword.length < 6) {
      toast.error("Password must be at least 6 characters.");
      return;
    }
    if (newPassword !== confirmNewPassword) {
      toast.error("The passwords do not match.");
      return;
    }

    setResettingUserPassword(true);
    try {
      const { data, error } = await supabase.functions.invoke("admin-reset-user-password", {
        body: { user_id: profile.id, password: newPassword },
      });
      if (error) {
        let message = error.message || "Unable to reset this user's password.";
        const context = (error as Error & { context?: Response }).context;
        if (context instanceof Response) {
          const body = await context.clone().json().catch(() => null);
          if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
            message = body.error;
          }
        }
        throw new Error(message);
      }
      if (data?.error) throw new Error(String(data.error));

      toast.success(`Password updated for ${profileLabel(profile)}.`);
      setPasswordResetProfile(null);
      setNewPassword("");
      setConfirmNewPassword("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to reset this user's password.");
    } finally {
      setResettingUserPassword(false);
    }
  };

  if (roleLoading) {
    return (
      <div className="min-h-screen bg-gradient-surface p-4 sm:p-6 space-y-4">
        <Skeleton className="h-10 w-56" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="min-h-screen bg-gradient-surface flex items-center justify-center p-6">
        <Card className="p-6 max-w-sm text-center space-y-3">
          <h1 className="text-lg font-semibold text-foreground">Admin access required</h1>
          <p className="text-sm text-muted-foreground">
            You need to be signed in with an administrator account to open this dashboard.
          </p>
          <Button asChild className="w-full">
            <Link to="/">Back to files</Link>
          </Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-surface">
      <header className="bg-card border-b border-border sticky top-0 z-10">
        <div className="px-3 sm:px-6 py-3 flex items-center gap-3">
          <Button variant="ghost" size="icon" asChild>
            <Link to="/" aria-label="Back to files">
              <ArrowLeft className="w-4 h-4" />
            </Link>
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="text-base sm:text-xl font-semibold text-foreground truncate">
              Admin dashboard
            </h1>
            <p className="text-xs text-muted-foreground truncate">
              User folders, storage usage and uploads
            </p>
          </div>
          <div className="flex items-center gap-2 sm:gap-3">
            <label className="flex min-h-9 items-center gap-2 rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground cursor-pointer">
              <Checkbox
                checked={showDelete}
                onCheckedChange={(checked) => setShowDelete(Boolean(checked))}
                aria-label="Show delete icons"
              />
              <span className="hidden sm:inline">Show delete icons</span>
              <span className="sm:hidden">Delete</span>
            </label>
            <Button variant="outline" size="sm" onClick={() => load()} disabled={loading}>
              <RefreshCw className={`w-4 h-4 sm:mr-2 ${loading ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">Refresh</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="p-3 sm:p-6 space-y-4 sm:space-y-6">
        {!openProfile && (
          <div className="flex gap-2 flex-wrap">
            {([
              { id: "users" as const, label: "Users", icon: Users, count: profiles.length },
              { id: "allfiles" as const, label: "All files", icon: FileText, count: rows.length },
              { id: "trash" as const, label: "Trash", icon: Archive, count: trashRows.length },
              { id: "duplicates" as const, label: "Duplicates", icon: Copy, count: duplicateGroups.length },
            ]).map(({ id, label, icon: Icon, count }) => (
              <Button
                key={id}
                variant={viewMode === id ? "default" : "outline"}
                size="sm"
                onClick={() => {
                  setViewMode(id);
                  setSelectedFile(null);
                }}
              >
                <Icon className="w-4 h-4 sm:mr-2" />
                {label}
                <span className="text-xs opacity-80">({count})</span>
              </Button>
            ))}
          </div>
        )}

        {!openProfile && viewMode === "users" && (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
              <Card className="p-4 flex items-center gap-3">
                <Users className="w-5 h-5 text-primary shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">Users</p>
                  <p className="text-lg font-semibold">{profiles.length}</p>
                </div>
              </Card>
              <Card className="p-4 flex items-center gap-3">
                <Database className="w-5 h-5 text-primary shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">Files</p>
                  <p className="text-lg font-semibold">{rows.length}</p>
                </div>
              </Card>
              <Card className="p-4 flex items-center gap-3 col-span-2 lg:col-span-1">
                <HardDrive className="w-5 h-5 text-primary shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">Total volume</p>
                  <p className="text-lg font-semibold">{megabytes(totalBytes)}</p>
                </div>
              </Card>
            </div>

            <Card className="p-4 space-y-4">
              <div className="flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-primary" />
                <h2 className="text-sm font-semibold text-foreground">Create new user</h2>
              </div>
              <p className="text-xs text-muted-foreground">
                Create an account with an email and unique username. It is ready to use immediately, without email verification.
              </p>

              <form onSubmit={handleCreateUser} className="grid gap-3 md:grid-cols-[1.3fr_1fr_1fr_1fr_auto]">
                <Input
                  type="email"
                  value={createUserForm.email}
                  onChange={(event) =>
                    setCreateUserForm((current) => ({ ...current, email: event.target.value }))
                  }
                  placeholder="Email"
                  aria-label="New user email"
                  required
                />
                <Input
                  type="text"
                  value={createUserForm.username}
                  onChange={(event) =>
                    setCreateUserForm((current) => ({ ...current, username: event.target.value }))
                  }
                  placeholder="Username"
                  aria-label="New user username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  minLength={3}
                  maxLength={32}
                  pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,31}"
                  required
                />
                <Input
                  type="text"
                  value={createUserForm.displayName}
                  onChange={(event) =>
                    setCreateUserForm((current) => ({ ...current, displayName: event.target.value }))
                  }
                  placeholder="Display name"
                  aria-label="New user display name"
                />
                <Input
                  type="password"
                  value={createUserForm.password}
                  onChange={(event) =>
                    setCreateUserForm((current) => ({ ...current, password: event.target.value }))
                  }
                  placeholder="Password"
                  aria-label="New user password"
                  minLength={6}
                  required
                />
                <Button type="submit" disabled={creatingUser}>
                  {creatingUser ? "Creating..." : "Create user"}
                </Button>
              </form>
            </Card>

            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search users by name or email"
                className="pl-9"
              />
            </div>

            {loading ? (
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-24 w-full" />
                ))}
              </div>
            ) : (
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {visibleProfiles.map((profile) => {
                  const stat = stats.get(profile.id) ?? { count: 0, bytes: 0 };
                  return (
                    <Card key={profile.id} className="p-3 hover:shadow-md transition-shadow">
                      <div className="flex items-start gap-2">
                        <Button
                          variant="ghost"
                          className="h-auto min-w-0 flex-1 justify-start px-1 py-1 text-left"
                          onClick={() => {
                            setOpenUserId(profile.id);
                            setSelectedFile(null);
                            setFileSearch("");
                          }}
                        >
                          <div className="flex w-full min-w-0 items-start gap-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-gradient-primary">
                              <Folder className="h-5 w-5 text-primary-foreground" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-medium text-foreground">
                                {profile.username || profile.display_name || "user"}
                              </p>
                              <p className="truncate text-xs text-muted-foreground">{profile.email}</p>
                              <div className="mt-2 flex flex-wrap items-center gap-2">
                                <Badge variant="secondary">{stat.count} files</Badge>
                                <Badge variant="outline">{megabytes(stat.bytes)}</Badge>
                              </div>
                            </div>
                            <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />
                          </div>
                        </Button>
                        <Button
                          variant="outline"
                          size="icon"
                          aria-label={`Reset password for ${profile.username || profile.display_name || profile.email || "user"}`}
                          title="Reset password"
                          onClick={() => {
                            setPasswordResetProfile(profile);
                            setNewPassword("");
                            setConfirmNewPassword("");
                          }}
                        >
                          <KeyRound className="h-4 w-4" />
                        </Button>
                      </div>
                    </Card>
                  );
                })}
                {visibleProfiles.length === 0 && (
                  <p className="text-sm text-muted-foreground">No users match that search.</p>
                )}
              </div>
            )}
          </>
        )}

        {!openProfile && viewMode === "allfiles" && (
          <section className="space-y-3" aria-label="All files">
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={allFileSearch}
                  onChange={(event) => setAllFileSearch(event.target.value)}
                  placeholder="Search files or username"
                  className="pl-9"
                  aria-label="Search all files by keyword or username"
                />
              </div>
              <Button
                variant="outline"
                size="sm"
                aria-label={fileSortDirection === "desc" ? "Sort smallest files first" : "Sort largest files first"}
                title={fileSortDirection === "desc" ? "Largest files first" : "Smallest files first"}
                onClick={() => setFileSortDirection((direction) => direction === "desc" ? "asc" : "desc")}
              >
                {fileSortDirection === "desc"
                  ? <ArrowDownWideNarrow className="w-4 h-4" />
                  : <ArrowUpWideNarrow className="w-4 h-4" />}
                <span>{fileSortDirection === "desc" ? "Largest first" : "Smallest first"}</span>
              </Button>
              <span className="text-xs text-muted-foreground whitespace-nowrap">{visibleAllFiles.length} files</span>
            </div>

            <Card className="divide-y divide-border">
              {loading ? (
                <div className="p-4 space-y-3"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>
              ) : visibleAllFiles.length === 0 ? (
                <p className="p-4 text-sm text-muted-foreground">
                  {allFileSearch ? "No files match that search." : "No files found."}
                </p>
              ) : visibleAllFiles.map((row) => {
                const eligible = canCompressFile(row) && Number(row.size) > 0;
                return (
                  <div key={row.id} className="flex items-center gap-3 p-3 sm:px-4">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      {row.type === "image"
                        ? <ImageIcon className="h-4 w-4 shrink-0 text-primary" />
                        : <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">{row.name}</p>
                        <p className="truncate text-xs text-muted-foreground">
                          {ownerNameById.get(row.user_id) ?? "user"} · {formatFileSize(Number(row.size) || 0)} · {new Date(row.created_at).toLocaleDateString()}
                        </p>
                        {compressingFileIds.has(row.id) && (
                          <p className="mt-1 truncate text-xs text-muted-foreground" role="status" aria-live="polite">
                            {compressionMessages.get(row.id) ?? "Preparing…"}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <label htmlFor={`compression-target-${row.id}`} className="hidden text-xs text-muted-foreground xl:inline">
                        Target
                      </label>
                      <Input
                        id={`compression-target-${row.id}`}
                        type="number"
                        inputMode="numeric"
                        min={1}
                        step={1}
                        disabled={!eligible || compressingFileIds.has(row.id)}
                        value={compressionTargets[row.id] ?? String(defaultCompressionTargetKb(row.size))}
                        onChange={(event) => setCompressionTargets((current) => ({
                          ...current,
                          [row.id]: event.target.value,
                        }))}
                        aria-label={`Target compressed size in KB for ${row.name}`}
                        title="Maximum replacement size in KB"
                        className="h-9 w-20 text-xs"
                      />
                      <span className="text-xs text-muted-foreground">KB</span>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Preview ${row.name} before compression`}
                      title="Preview original file"
                      onClick={() => setPreviewFile(row)}
                      className="shrink-0"
                    >
                      <Eye className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!eligible || compressingFileIds.has(row.id)}
                      aria-label={compressingFileIds.has(row.id) ? `Compressing ${row.name}` : `Compress and replace ${row.name}`}
                      title={eligible ? "Compress with best available quality and replace the stored file" : "Only stored PDF, JPG, PNG, or WebP files can be compressed"}
                      onClick={() => setPendingCompression(row)}
                      className="shrink-0"
                    >
                      {compressingFileIds.has(row.id)
                        ? <Loader2 className="h-4 w-4 animate-spin sm:mr-2" />
                        : <Shrink className="h-4 w-4 sm:mr-2" />}
                      <span className="hidden sm:inline">{compressingFileIds.has(row.id) ? "Compressing…" : "Compress & replace"}</span>
                    </Button>
                  </div>
                );
              })}
            </Card>
          </section>
        )}

        {!openProfile && viewMode === "trash" && (
          <Card className="divide-y divide-border">
            {trashRows.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">Trash is empty.</p>
            ) : (
              trashRows.map((row) => (
                <div
                  key={row.id}
                  className={`flex items-center gap-2 p-3 ${
                    selectedFile?.id === row.id ? "bg-accent" : ""
                  }`}
                >
                  <button
                    className="flex-1 text-left min-w-0"
                    onClick={() => setSelectedFile(toFileItem(row))}
                  >
                    <p className="text-sm font-medium truncate">{row.name}</p>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {ownerNameById.get(row.user_id) ?? "user"} ·{" "}
                      {formatFileSize(Number(row.size) || 0)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Deleted {new Date(row.deleted_at ?? "").toLocaleString()}
                    </p>
                  </button>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Restore ${row.name}`}
                    onClick={() => handleRestore(row.id)}
                  >
                    <Undo2 className="w-4 h-4 sm:mr-2" />
                    <span className="hidden sm:inline">Restore</span>
                  </Button>
                  {showDelete && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Delete forever ${row.name}`}
                      onClick={() => confirmDelete(() => handleDeleteForever(row.id), row.name)}
                    >
                      <Trash2 className="w-4 h-4 text-destructive" />
                    </Button>
                  )}
                </div>
              ))
            )}
          </Card>
        )}

        {!openProfile && viewMode === "duplicates" && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Same name and same size found across all users' folders.{" "}
              {duplicateGroups.length > 0 &&
                `Total wasted space: ${formatFileSize(dupWaste)}. The first copy is marked "Keep".`}
            </p>
            {duplicateGroups.length === 0 && (
              <Card className="p-4">
                <p className="text-sm text-muted-foreground">No duplicate files found.</p>
              </Card>
            )}
            {duplicateGroups.map((group) => (
              <Card key={group.key} className="p-4 space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <Copy className="w-4 h-4 text-primary shrink-0" />
                  <p className="text-sm font-medium text-foreground truncate flex-1">{group.name}</p>
                  <Badge variant="secondary">{group.files.length} copies</Badge>
                  <Badge variant="outline">{formatFileSize(group.wastedBytes)} wasted</Badge>
                </div>
                <div className="divide-y divide-border">
                  {group.files.map((row, index) => (
                    <div key={row.id} className="flex items-center gap-2 py-2">
                      <p className="text-xs text-muted-foreground truncate min-w-0 flex-1">
                        {ownerNameById.get(row.user_id) ?? "user"} ·{" "}
                        {formatFileSize(Number(row.size) || 0)} ·{" "}
                        {new Date(row.created_at).toLocaleDateString()}
                      </p>
                      {index === 0 ? (
                        <Badge variant="secondary">Keep</Badge>
                      ) : (
                        showDelete && (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Trash duplicate ${row.id}`}
                            onClick={() => confirmDelete(() => moveToTrash(row.id), row.name)}
                          >
                            <Trash2 className="w-4 h-4 text-destructive" />
                          </Button>
                        )
                      )}
                    </div>
                  ))}
                </div>
              </Card>
            ))}
          </div>
        )}

        {openProfile && (
          <>
            <div className="flex items-center gap-3 flex-wrap">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setOpenUserId(null);
                  setSelectedFile(null);
                  setFileSearch("");
                }}
              >
                <ArrowLeft className="w-4 h-4 mr-2" />
                All users
              </Button>
              <div className="min-w-0">
                <h2 className="font-semibold text-foreground truncate">
                  {openProfile.username || openProfile.display_name || "user"}
                </h2>
                <p className="text-xs text-muted-foreground truncate">{openProfile.email}</p>
              </div>
              <Badge variant="outline" className="ml-auto">
                {megabytes(stats.get(openProfile.id)?.bytes ?? 0)} used
              </Badge>
            </div>

            <div className="grid lg:grid-cols-[minmax(0,380px)_1fr] gap-4">
              <div className="space-y-4">
                <Card className="overflow-hidden">
                  <div className="px-4 py-2 border-b border-border">
                    <p className="text-sm font-medium">Upload to this folder</p>
                  </div>
                  <AdminPanel targetUserId={openProfile.id} onFileUpload={() => load()} />
                </Card>

                <div className="relative">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={fileSearch}
                    onChange={(e) => setFileSearch(e.target.value)}
                    placeholder="Search files"
                    className="pl-9"
                    aria-label="Search files"
                  />
                </div>

                <Card className="divide-y divide-border max-h-[60vh] overflow-y-auto">
                  {visibleOpenFiles.length === 0 && (
                    <p className="p-4 text-sm text-muted-foreground">
                      {fileSearch ? "No files match that search." : "This user has no files yet."}
                    </p>
                  )}
                  {visibleOpenFiles.map((row) => (
                    <div
                      key={row.id}
                      className={`flex items-center gap-2 p-3 ${
                        selectedFile?.id === row.id ? "bg-accent" : ""
                      }`}
                    >
                      <button
                        className="flex-1 text-left min-w-0"
                        onClick={() => setSelectedFile(toFileItem(row))}
                      >
                        <p className="text-sm font-medium truncate">{row.name}</p>
                        <p className="text-[11px] text-muted-foreground truncate">
                          {ownerNameById.get(row.user_id) ?? "user"}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {formatFileSize(Number(row.size) || 0)} ·{" "}
                          {new Date(row.created_at).toLocaleDateString()}
                        </p>
                      </button>
                      {showDelete && row.user_id === userId && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Delete ${row.name}`}
                          onClick={() => confirmDelete(() => moveToTrash(row.id), row.name)}
                        >
                          <Trash2 className="w-4 h-4 text-destructive" />
                        </Button>
                      )}
                    </div>
                  ))}
                </Card>
              </div>

              <Card className="p-2 sm:p-4 min-h-[50vh]">
                <ErrorBoundary resetKey={selectedFile?.id ?? "none"}>
                  <FilePreview
                    key={selectedFile?.id ?? "none"}
                    file={selectedFile}
                    onDelete={showDelete && selectedFile?.id && rows.find((row) => row.id === selectedFile.id)?.user_id === userId ? moveToTrash : undefined}
                    isAdmin
                    isLoading={false}
                  />
                </ErrorBoundary>
              </Card>
            </div>
          </>
        )}
      </main>
      <AlertDialog open={pendingCompression !== null} onOpenChange={(open) => !open && setPendingCompression(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Compress and replace this file?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingCompression && (
                <>
                  <span className="font-medium text-foreground">{pendingCompression.name}</span> will be compressed using the existing best-quality settings, then replaced with the smaller copy. The current copy stays available unless the replacement succeeds.
                  {" "}The replacement must be at or below {compressionTargetKbFor(pendingCompression)} KB.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={pendingCompression !== null && compressingFileIds.has(pendingCompression.id)}
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={pendingCompression === null || compressingFileIds.has(pendingCompression.id)}
              onClick={(event) => {
                event.preventDefault();
                const row = pendingCompression;
                setPendingCompression(null);
                if (row) void compressAndReplace(row, compressionTargetKbFor(row));
              }}
            >
              {pendingCompression !== null && compressingFileIds.has(pendingCompression.id)
                ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Compressing…</>
                : "Compress & replace"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog
        open={passwordResetProfile !== null}
        onOpenChange={(open) => !open && closePasswordReset()}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reset password</DialogTitle>
            <DialogDescription>
              Set a new sign-in password for {passwordResetProfile?.username || passwordResetProfile?.display_name || passwordResetProfile?.email || "this user"}. Share it with them securely.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleResetUserPassword} className="space-y-4">
            <div className="space-y-2">
              <label htmlFor="admin-new-password" className="text-sm font-medium">New password</label>
              <Input
                id="admin-new-password"
                type="password"
                autoComplete="new-password"
                minLength={6}
                required
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <label htmlFor="admin-confirm-new-password" className="text-sm font-medium">Confirm new password</label>
              <Input
                id="admin-confirm-new-password"
                type="password"
                autoComplete="new-password"
                minLength={6}
                required
                value={confirmNewPassword}
                onChange={(event) => setConfirmNewPassword(event.target.value)}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={closePasswordReset} disabled={resettingUserPassword}>
                Cancel
              </Button>
              <Button type="submit" disabled={resettingUserPassword || !newPassword || !confirmNewPassword}>
                {resettingUserPassword ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Updating…</> : "Update password"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={previewFile !== null} onOpenChange={(open) => !open && setPreviewFile(null)}>
        <DialogContent className="flex h-[90vh] max-h-[900px] w-[calc(100vw-1rem)] max-w-5xl flex-col gap-3 p-3 sm:p-5">
          <DialogHeader className="shrink-0">
            <DialogTitle className="truncate pr-8">{previewFile?.name ?? "File preview"}</DialogTitle>
            <DialogDescription className="sr-only">
              Original file preview before compression.
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-auto">
            <ErrorBoundary resetKey={previewFile?.id ?? "none"}>
              <FilePreview
                key={previewFile?.id ?? "none"}
                file={previewFile ? toFileItem(previewFile) : null}
                isAdmin
                isLoading={false}
              />
            </ErrorBoundary>
          </div>
        </DialogContent>
      </Dialog>
      {deleteDialog}
    </div>
  );
};

export default Admin;

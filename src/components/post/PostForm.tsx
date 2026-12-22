"use client";
import { CustodyFields, type CustodyInstitution } from "./CustodyFields";
import { custodyInputOf, custodyInputSchema, type CustodyInput } from "@/lib/posts/custodySchema";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { clearDeferredDraft, readDeferredDraft, saveDeferredDraft } from "@/lib/posts/deferredDraft";
import { preparePostSubmission } from "@/app/postSubmissionActions";
import { postFunnel, trackPostFunnel } from "@/lib/metrics/postFunnelClient";
import { POST_FUNNEL_KEY, type PostFunnel } from "@/lib/metrics/postFunnel";

import {
  CAMPUSES,
  DEFAULT_CAMPUS,
  POST_DESCRIPTION_MAX_LENGTH,
  POST_TITLE_MAX_LENGTH,
} from "@/lib/posts/schema";
import type { PostType } from "@/lib/posts/schema";
import { getLocalizedLocationSuggestions, getLocationSuggestions } from "@/lib/posts/campusLocations";
import { suggestBuildings, withBuilding } from "@/lib/posts/buildings";
import { ImageProcessingError, prepareImageForUpload, UploadRateLimitedError, uploadPostImage } from "@/lib/images/client";
import { browserStorage, clearDraft, draftKey, readDraft, writeDraft, type PostDraft } from "@/lib/posts/postDraft";
import { belongsToPrevious, receiptRedirect } from "@/lib/posts/nextPostDraft";
import { isValidCategorySelection } from "@/lib/posts/categoryTaxonomy";
import { LOCALE_INTL_TAG } from "@/lib/i18n/config";
import { MAX_IMAGES_PER_POST } from "@/lib/images/config";
import {
  formatPartialUploadFailureMessage,
  resolveFinalImageIds,
  selectNewImages,
  type GalleryItem,
} from "@/lib/images/galleryState";
import { PostImageManager } from "./PostImageManager";
import { ChevronRightIcon } from "@/components/icons";
import { CategoryPicker } from "./CategoryPicker";
import { DetailChips } from "./DetailChips";
import { pruneDetailsForCategory } from "@/lib/posts/detailQuestions";
import { categoryBodyFields, initialCategoryState, type CategoryFormValue } from "./categoryFormState";
import { Button } from "@/components/ui/Button";
import { PostAsSelector } from "@/components/organization/PostAsSelector";
import { useI18n } from "@/lib/i18n/client";
import { campusLabelKey } from "@/lib/i18n/labels";
import type { TranslationKey } from "@/lib/i18n/translate";
import { nowAsKstDateTimeLocalValue } from "@/lib/posts/kstDateTime";
import type { NextPostDefaults } from "@/lib/posts/nextPostDefaults";
import { DEPARTMENT_OPTIONS, campusForDepartment, readDepartmentPref, writeDepartmentPref } from "@/lib/posts/departmentCampus";

const FIELD_CLASS =
  "rounded-lg border border-border bg-transparent px-3 py-2.5 text-sm text-foreground disabled:opacity-60";

function RequiredMark() {
  return (
    <span className="text-destructive" aria-hidden="true">
      {" "}
      *
    </span>
  );
}

type PostFormValues = {
  custody?: (CustodyInput & { confirmedAt?: string | null }) | null;
  title: string;
  description: string;
  // Legacy category (always set) plus the taxonomy codes, null when the
  // post hasn't been migrated yet -- see categoryFormState.ts's
  // initialCategoryState for how the picker is seeded from them.
  category: string;
  categoryCode: string | null;
  subcategory: string | null;
  // Phase P-5: null means the poster marked this as unknown -- see
  // schema.prisma's own comment on LostPost.location/lostAt. Never an
  // empty string or a "미상" placeholder.
  location: string | null;
  campus: string;
  // 분실/습득 날짜/시각 분리 (posts/eventDate.ts): the KST date
  // ("YYYY-MM-DD", null = 날짜 모름) and time ("HH:mm", null = 시간 모름 --
  // always null when the date is unknown).
  dateValue: string | null;
  timeValue: string | null;
  // Phase 11-4D: replaces the old single `imageUrl` -- an existing post's
  // current PostImage rows, already ordered by displayOrder (index 0 is
  // primary) by getLostPost/getFoundPost. Empty array for a post with no
  // image, same as before (never a broken-image placeholder).
  images: { id: number; imageUrl: string }[];
  // Phase 12-7 §4: null for a personal post -- the post's current
  // attribution, only ever read in edit mode to seed the 게시 주체
  // selector's initial value.
  organizationId: number | null;
  // Only meaningful alongside organizationId -- lets the selector show the
  // post's *current* organization even if the editor is no longer an
  // ACTIVE member of it (so myOrganizations, fetched fresh, wouldn't
  // otherwise include it as a selectable option).
  organizationName: string | null;
};

type PostFormProps = {
  type: PostType;
  postId?: number; // present in edit mode
  initialValues?: PostFormValues;
  // Phase 12-5 §13/§14, Phase 12-7 §4: the current user's own
  // ACTIVE-organization memberships, fetched server-side (see lost/new,
  // found/new, post/[id]/edit page.tsx) -- never built from client state.
  // Passed in both create and edit mode now (Phase 12-7 reverses Phase
  // 12-5's "fixed at creation" policy) -- edit mode also lets the poster
  // move a post between 개인/단체 A/단체 B.
  myOrganizations?: { organizationId: number; organizationName: string }[];
  // 연속 등록 ("다음 습득물 등록"): create mode only -- the campus and 게시
  // 주체 of the poster's previous post (see posts/nextPostDefaults.ts).
  // Nothing about the item itself is ever carried over.
  defaults?: NextPostDefaults | null;
  // 임시저장: the signed-in account, set only on the create pages -- drafts
  // are kept per account and board (see posts/postDraft.ts). Edit mode never
  // has one.
  draftOwnerId?: number | null;
  // 보관 상태 > 기관에 맡김: registered 관리 기관 (name + campus), fetched
  // server-side on the found pages -- suggestions only.
  custodyInstitutions?: readonly CustodyInstitution[];
  // 사진 먼저 (단계 4 X-1): set by found/new from the request's User-Agent /
  // Sec-CH-UA-Mobile (a phone or tablet, which has a camera at hand). Decided on
  // the server so the order never jumps after hydration.
  photoFirstDevice?: boolean;
};

const DATE_FIELD = { lost: "lostDate", found: "foundDate" } as const;
const TIME_FIELD = { lost: "lostTime", found: "foundTime" } as const;
// 다국어(i18n) Phase: 폼이 서버로 보내는 필드 이름(DATE_FIELD/TIME_FIELD)은
// 그대로 두고, 사람이 읽는 라벨/placeholder만 번역 키로 바꿨다.
const DATE_LABEL_KEY: Record<PostType, TranslationKey> = { lost: "form.lostDate", found: "form.foundDate" };
// 장소·날짜 입력 UX: "where it was lost" vs "where it was found" -- never
// the place it's kept now, which the help line says to put in the
// description instead.
const LOCATION_LABEL_KEY: Record<PostType, TranslationKey> = { lost: "form.lostLocation", found: "form.foundLocation" };
const LOCATION_HELP_KEY: Record<PostType, TranslationKey> = { lost: "form.lostLocationHelp", found: "form.foundLocationHelp" };
const TITLE_PLACEHOLDER_KEY: Record<PostType, TranslationKey> = {
  lost: "form.lost.titlePlaceholder",
  found: "form.found.titlePlaceholder",
};
const DESCRIPTION_PLACEHOLDER_KEY: Record<PostType, TranslationKey> = {
  lost: "form.lost.descriptionPlaceholder",
  found: "form.found.descriptionPlaceholder",
};


// Phase H-5-3: in edit mode, only include a field in the PATCH body when it
// actually differs from the value the form was seeded with -- this is what
// lets the server's own EMBEDDING_INPUT_FIELDS.some(field => field in rest)
// check (src/lib/posts/aiService.ts's updateLostPost/updateFoundPost)
// actually skip re-embedding for an edit that didn't touch title/
// description/category/location, instead of always re-triggering it just
// because those keys were always present in the request body regardless of
// whether their values changed. In create mode (isEdit=false, no
// initialValues to compare against), every field is always included --
// exactly the existing behavior, unchanged. updateLostPostSchema/
// updateFoundPostSchema (createXPostSchema.partial()) already accept a
// partial body server-side, so omitting an unchanged field here needs no
// API/schema change.
function fieldIfChanged<T>(isEdit: boolean, key: string, current: T, initial: T | undefined) {
  if (!isEdit || initial === undefined || current !== initial) {
    return { [key]: current };
  }
  return {};
}

// useSyncExternalStore's "is this the browser yet" probe: nothing to subscribe to.
const subscribeNothing = () => () => {};

// Two-way 모름 / 알고 있어요 choice for place and date: a visible segmented
// control instead of a small text link, with 모름 as the default.
function KnownToggle({
  unknown,
  onChange,
  disabled,
  label,
}: {
  unknown: boolean;
  onChange: (unknown: boolean) => void;
  disabled: boolean;
  label: string;
}) {
  const { t } = useI18n();
  const base = "min-h-9 px-3 text-xs font-medium transition-colors disabled:opacity-60";
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 overflow-hidden rounded-lg border border-border">
      {([true, false] as const).map((value) => (
        <button
          key={String(value)}
          type="button"
          aria-pressed={unknown === value}
          disabled={disabled}
          onClick={() => onChange(value)}
          className={`${base} ${unknown === value ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground"}`}
        >
          {value ? t("form.unknown") : t("form.known")}
        </button>
      ))}
    </div>
  );
}

export function PostForm({ type, postId, initialValues, myOrganizations = [], defaults = null, draftOwnerId = null, custodyInstitutions = [], photoFirstDevice = false }: PostFormProps) {
  // null: not answered yet -- a new found post must pick one (no default is
  // assumed); an older post without custody info keeps none until changed.
  const initialCustody: CustodyInput | null = initialValues?.custody ? custodyInputOf(initialValues.custody) : null;
  // Edit mode never carries defaults over.
  const nextDefaults = postId === undefined ? defaults : null;
  // 연속 등록 (단계 4 O-1): a found post starts from the previous post's
  // 직접 보관 / 기관에 맡김 (see nextPostDefaults.ts); the notice above the
  // form says so and the answer can still be changed or cleared.
  const carriedCustody = type === "found" ? (nextDefaults?.custody ?? null) : null;
  const [custody, setCustody] = useState<CustodyInput | null>(initialCustody ?? carriedCustody);
  // 기타 chosen but left empty: asked for on submit, next to its field.
  const [custodyError, setCustodyError] = useState<string | null>(null);
  const custodyNoteRef = useRef<HTMLTextAreaElement>(null);
  const router = useRouter();
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [deferredReady, setDeferredReady] = useState(postId !== undefined);
  const [draftStorageFailed, setDraftStorageFailed] = useState(false);
  const funnelRef = useRef<PostFunnel | null>(null);
  // Set synchronously on submit, before `pending` re-renders the button
  // disabled -- a quick double tap must not create the same post twice.
  const submittingRef = useRef(false);
  // Phase 12-5 §13: "개인" (null) or one of myOrganizations's ids -- only
  // ever read in create mode (see handleSubmit below, gated on !isEdit),
  // so this has no effect on an edit submission regardless of its value.
  const [organizationId, setOrganizationId] = useState<number | null>(
    initialValues?.organizationId ?? nextDefaults?.organizationId ?? null,
  );
  // Phase 11-4D: replaces selectedFile/removeExisting -- one ordered list
  // covering both the post's surviving existing images (edit mode) and any
  // new files picked in this session, array order == displayOrder, index 0
  // == primary. See src/lib/images/galleryState.ts's own comment for the
  // full design (why existing-image deletion is immediate but new-file
  // upload/attach/reorder are deferred to submit).
  const [items, setItems] = useState<GalleryItem[]>(
    () => initialValues?.images.map((img) => ({ kind: "existing" as const, id: img.id, url: img.imageUrl })) ?? [],
  );
  // Set only by the up/down reorder buttons -- lets applyImageChanges skip
  // the reorder API call entirely on the (very common) unmodified-order
  // submit, instead of unconditionally re-sending the current order every
  // time regardless of whether it changed.
  const [reordered, setReordered] = useState(false);
  // In-flight indicator for one existing image's own immediate DELETE
  // call -- PostImageManager disables just that item's controls while set,
  // not the whole gallery.
  const [deletingExistingId, setDeletingExistingId] = useState<number | null>(null);
  // Mirrors `items` for the unmount-cleanup effect further down, which
  // must read the *latest* items (not the empty array from this
  // component's very first render) without re-running on every items
  // change -- see that effect's own comment. Synced in its own effect
  // (never written during render -- React refs must only be read/written
  // from an effect or event handler, never render itself).
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  // Phase G-2: set only once the post row itself is confirmed saved (right
  // before applyImageChanges runs) -- lets the error banner below offer a
  // concrete "다시 시도"/게시물로 이동 action instead of just prose, since at
  // that point the post already exists at a real id/url regardless of
  // whether the image step succeeds.
  const [savedPostId, setSavedPostId] = useState<number | null>(null);
  // A new post that is already saved (only its photos failed): the post
  // fields can't be submitted again -- that would create a second copy of
  // the same post. Only the photos stay editable, and the submit button
  // retries them.
  const createdAlready = postId === undefined && savedPostId !== null;
  const fieldsLocked = pending || createdAlready || (postId === undefined && !deferredReady);
  // Phase H-3: 위치 stays an uncontrolled native input (read via FormData
  // in handleSubmit, unchanged) -- this ref only lets a suggestion chip
  // write into it directly, the same way a user's own typing would,
  // without turning the field into controlled state just for this.
  const locationInputRef = useRef<HTMLInputElement>(null);
  // Phase I section 5: the popover this ref anchors replaces the old
  // always-visible chip row below the input -- see the "위치" label's own
  // comment further down for the full rationale.
  const locationMenuRef = useRef<HTMLDivElement>(null);
  const [locationMenuOpen, setLocationMenuOpen] = useState(false);
  // Phase 31: required, unlike the earlier decorative version of this
  // control -- always starts on a real value (the existing post's campus
  // in edit mode, DEFAULT_CAMPUS for a brand-new one), and the toggle
  // buttons below no longer allow deselecting back to "none".
  const [campus, setCampus] = useState<string>(initialValues?.campus ?? nextDefaults?.campus ?? DEFAULT_CAMPUS);
  // 다국어(i18n) Phase: 폼이 실제로 제출하는 값은 항상 위 `campus` 원문
  // (DB/zod가 아는 한국어 문자열)이고, 이 키는 화면에 보여줄 라벨을
  // 고를 때만 쓴다.
  const campusKey = campusLabelKey(campus);
  // 학과별 기본 캠퍼스 추천: 신규 등록에서만, 이 기기에 저장된 학과 선택으로
  // 캠퍼스 초기값을 정한다(서버 전송 없음). 사용자가 캠퍼스를 직접 바꿨거나
  // 연속 등록 기본값이 있으면 건드리지 않고, 추천으로 정해진 값은 "시작"
  // 지표의 기준(baselineCampus)으로 삼아 입력 시작으로 세지 않는다.
  const [department, setDepartment] = useState("");
  const [baselineCampus, setBaselineCampus] = useState<string>(nextDefaults?.campus ?? DEFAULT_CAMPUS);
  const campusTouchedRef = useRef(false);
  useEffect(() => {
    if (postId !== undefined || nextDefaults) return;
    const stored = readDepartmentPref(browserStorage());
    const suggested = campusForDepartment(stored);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (stored && suggested) setDepartment(stored);
    if (suggested && !campusTouchedRef.current) {
      setCampus(suggested);
      setBaselineCampus(suggested);
    }
    // 처음 한 번만 읽는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const chooseDepartment = (value: string) => {
    setDepartment(value);
    writeDepartmentPref(browserStorage(), value || null);
    const suggested = campusForDepartment(value);
    if (suggested) {
      campusTouchedRef.current = true;
      setCampus(suggested);
    }
  };
  // Phase P-5: "미상" toggles -- initialized from whether the existing post
  // (edit mode) actually has a null location/date, never guessed from an
  // empty string. Create mode has no initialValues at all, so both default
  // to false (알고 있음), matching the form's pre-P-5 behavior exactly when
  // never touched.
  // 카테고리 대분류-소분류: controlled selection (not FormData) so the
  // subcategory chips and the suggestion can follow it. initialCategory is
  // what an edit compares against to decide whether to send the category.
  const initialCategory = initialCategoryState(initialValues);
  const [categoryValue, setCategoryValue] = useState<CategoryFormValue>({
    categoryCode: initialCategory.categoryCode,
    subcategory: initialCategory.subcategory,
  });
  // Mirrors of the (still uncontrolled) title/description inputs, read only
  // by CategoryPicker's suggestion hint.
  const [titleText, setTitleText] = useState(initialValues?.title ?? "");
  const [descriptionText, setDescriptionText] = useState(initialValues?.description ?? "");
  // 장소·날짜 입력 UX: a new post starts with both place and date as 모름
  // -- the poster fills in only what they actually know. Editing restores
  // exactly what's stored.
  const [locationUnknown, setLocationUnknown] = useState(initialValues ? initialValues.location === null : true);
  // N-3: mirror of the (uncontrolled) location input, read only for the
  // building hints under it.
  const [locationTyped, setLocationTyped] = useState(initialValues?.location ?? "");
  const buildingHints = suggestBuildings(campus, locationTyped);
  const [dateUnknown, setDateUnknown] = useState(initialValues ? initialValues.dateValue === null : true);
  // Create-form default for the date/time inputs (KST "now"), fixed at mount.
  const [defaultNow] = useState(nowAsKstDateTimeLocalValue);
  // The exact time is opt-in: off by default, on only for a post that
  // already has a stored time. The date input keeps its value either way.
  const [exactTime, setExactTime] = useState(
    initialValues !== undefined && initialValues.dateValue !== null && initialValues.timeValue !== null,
  );
  const timeUnknown = !exactTime;

  // Same outside-click-to-close mechanism PostManageMenu already
  // established (Phase H-6) -- plain useState + a document listener, no
  // new dependency, no setState-inside-useEffect for the open/close state
  // itself (only this cleanup-driven close does, which is the same
  // already-accepted pattern PostManageMenu uses).
  useEffect(() => {
    if (!locationMenuOpen) return;
    function handleClickOutside(event: MouseEvent) {
      if (locationMenuRef.current && !locationMenuRef.current.contains(event.target as Node)) {
        setLocationMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [locationMenuOpen]);

  // Revokes every remaining "new" item's blob: preview URL on unmount --
  // reads itemsRef (kept in sync every render above) rather than `items`
  // itself, since a cleanup-only effect with `[]` deps must not re-run (and
  // so must not close over a stale, possibly-empty `items`) every time the
  // gallery changes; it only needs the *latest* value once, at the one
  // point it actually runs (true unmount).
  useEffect(() => {
    return () => {
      for (const item of itemsRef.current) {
        if (item.kind === "new") URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  // ---------- 임시저장 (create mode only) ----------
  const formRef = useRef<HTMLFormElement>(null);
  const draftStorageKey = postId === undefined && draftOwnerId ? draftKey(draftOwnerId, type) : null;
  // A draft found on arrival, offered until restored, discarded, or replaced
  // by the first edit. Read once the page is hydrated (localStorage exists
  // only in the browser) -- the same useSyncExternalStore pattern as
  // ThemeSettings, so no setState runs inside an effect.
  const hydrated = useSyncExternalStore(subscribeNothing, () => true, () => false);
  // The post this 연속 등록 follows (null otherwise): its own draft is never offered here.
  const previousPostId = nextDefaults?.afterId ?? null;
  const storedDraft = useMemo(() => {
    const draft = hydrated && draftStorageKey ? readDraft(browserStorage(), draftStorageKey) : null;
    return belongsToPrevious(draft, previousPostId) ? null : draft;
  }, [hydrated, draftStorageKey, previousPostId]);
  const [draftOfferClosed, setDraftOfferClosed] = useState(false);
  const pendingDraft = draftOfferClosed ? null : storedDraft;
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(null);
  const [restoredPhotoCount, setRestoredPhotoCount] = useState(0);
  const draftBaselineRef = useRef<string | null>(null);
  const draftClosedRef = useRef(false);
  const draftTimerRef = useRef<number | null>(null);

  const fieldValue = (name: string) =>
    (formRef.current?.elements.namedItem(name) as HTMLInputElement | null)?.value ?? "";
  const currentDraft = (): Omit<PostDraft, "savedAt"> => ({
    title: titleText,
    description: descriptionText,
    categoryCode: categoryValue.categoryCode,
    subcategory: categoryValue.subcategory,
    campus,
    location: fieldValue("location"),
    locationUnknown,
    date: fieldValue("date"),
    time: fieldValue("time"),
    dateUnknown,
    exactTime,
    organizationId,
    ...(savedPostId !== null && { createdPostId: savedPostId, attachedImages: items.filter((item): item is Extract<GalleryItem, { kind: "existing" }> => item.kind === "existing").map(item => ({ id: item.id, imageUrl: item.url })) }),
    ...(type === "found" && custody && { custody }),
    photoCount: items.filter((item) => item.kind === "new").length,
  });

  // Saves shortly after any change (typing, toggles, category, photos).
  // Nothing is written until the form differs from how it first rendered,
  // so merely opening the page never replaces an earlier draft.
  const [draftTick, setDraftTick] = useState(0);
  useEffect(() => {
    if (postId !== undefined) return;
    let active = true;
    funnelRef.current = postFunnel(type, draftOwnerId !== null);
    void trackPostFunnel(funnelRef.current, "enter");
    void readDeferredDraft(type, draftOwnerId).then(async found => {
      if (!active) return;
      // 연속 등록 (단계 4 O-1): a draft or receipt left by the post this one
      // follows (its photos failed and the poster moved on) belongs to that
      // post -- it must not fill the next item's form or send it back there.
      const restored = belongsToPrevious(found?.draft, previousPostId) ? null : found;
      if (found && !restored) void clearDeferredDraft(type).catch(() => {});
      if (draftStorageKey && belongsToPrevious(readDraft(browserStorage(), draftStorageKey), previousPostId)) {
        clearDraft(browserStorage(), draftStorageKey);
      }
      if (!restored) {
        try {
          const receipt = JSON.parse(sessionStorage.getItem(`mju-find:post-receipt:${type}`) ?? "null");
          const resumeId = receiptRedirect(receipt, draftOwnerId, previousPostId, Date.now());
          if (resumeId !== null) router.replace(`/post/${resumeId}/edit?type=${type}`);
          else sessionStorage.removeItem(`mju-find:post-receipt:${type}`);
        } catch {}
        return;
      }
      applyDraft(restored.draft);
      setRestoredPhotoCount(0);
      if (restored.draft.createdPostId) setSavedPostId(restored.draft.createdPostId);
      setItems([
        ...(restored.draft.attachedImages ?? []).map(image => ({ kind: "existing" as const, id: image.id, url: image.imageUrl })),
        ...restored.photos.map(file => ({ kind: "new" as const, localId: crypto.randomUUID(), file, previewUrl: URL.createObjectURL(file) })),
      ]);
      if (restored.authenticated) await trackPostFunnel(funnelRef.current, "login_success");
    }).catch(() => { if (active) setDraftStorageFailed(true); }).finally(() => { if (active) setDeferredReady(true); });
    return () => { active = false; };
    // Initial restore only. Changes are persisted by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, postId, draftOwnerId]);

  useEffect(() => {
    if (postId !== undefined || !deferredReady || draftClosedRef.current) return;
    const snapshot = { ...currentDraft(), savedAt: Date.now() };
    const photos = items.filter((item): item is Extract<GalleryItem, { kind: "new" }> => item.kind === "new").map(item => item.file);
    // What 연속 등록 filled in (campus, 게시 주체, 보관 상태) is the starting
    // point, not the start of input.
    const custodyChanged = JSON.stringify(snapshot.custody ?? null) !== JSON.stringify(carriedCustody);
    if (snapshot.title || snapshot.description || snapshot.photoCount || !snapshot.locationUnknown || !snapshot.dateUnknown || custodyChanged || snapshot.campus !== baselineCampus || snapshot.organizationId !== (nextDefaults?.organizationId ?? null)) void trackPostFunnel(funnelRef.current, "start");
    const save = () => draftClosedRef.current ? Promise.resolve() : saveDeferredDraft(type, draftOwnerId, snapshot, photos);
    // Persist on every edit, including photos, and flush on pagehide. Encryption
    // of unchanged files is cached; text changes only encrypt the small fields.
    void save().catch(() => setDraftStorageFailed(true));
    const flush = () => { void save().catch(() => {}); };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deferredReady, draftTick, type, postId, draftOwnerId, titleText, descriptionText, categoryValue, campus, locationUnknown, dateUnknown, exactTime, organizationId, items, custody, savedPostId]);
  useEffect(() => {
    if (!draftStorageKey || !deferredReady || draftClosedRef.current) return;
    const snapshot = JSON.stringify(currentDraft());
    if (draftBaselineRef.current === null) {
      draftBaselineRef.current = snapshot;
      return;
    }
    if (snapshot === draftBaselineRef.current) return;
    const timer = window.setTimeout(() => {
      draftTimerRef.current = null;
      if (draftClosedRef.current) return;
      setDraftOfferClosed(true);
      const now = Date.now();
      const stored = writeDraft(browserStorage(), draftStorageKey, { ...currentDraft(), savedAt: now });
      setDraftSavedAt(stored ? now : null);
    }, 800);
    draftTimerRef.current = timer;
    return () => window.clearTimeout(timer);
    // currentDraft() reads exactly these values (plus the uncontrolled
    // inputs, which bump draftTick through the form's onInput).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deferredReady, draftStorageKey, draftTick, titleText, descriptionText, categoryValue, campus, locationUnknown, dateUnknown, exactTime, organizationId, items, custody]);

  function setFieldValue(name: string, value: string) {
    const input = formRef.current?.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null;
    if (input) input.value = value;
  }

  function restoreDraft() {
    if (pendingDraft) applyDraft(pendingDraft);
  }

  function applyDraft(d: PostDraft) {
    if (Number.isSafeInteger(d.createdPostId) && d.createdPostId! > 0) setSavedPostId(d.createdPostId!);
    const storedCustody = custodyInputSchema.safeParse(d.custody);
    if (storedCustody.success) setCustody(storedCustody.data);
    setFieldValue("title", d.title);
    setFieldValue("description", d.description);
    setFieldValue("location", d.location);
    setLocationTyped(d.location);
    if (d.date) setFieldValue("date", d.date);
    if (d.time) setFieldValue("time", d.time);
    setTitleText(d.title);
    setDescriptionText(d.description);
    // Only values that are still valid now are taken back.
    if (d.categoryCode !== null && isValidCategorySelection(d.categoryCode, d.subcategory)) {
      setCategoryValue({ categoryCode: d.categoryCode, subcategory: d.subcategory } as CategoryFormValue);
    }
    if (getLocationSuggestions(d.campus).length > 0) setCampus(d.campus);
    setLocationUnknown(d.locationUnknown);
    setDateUnknown(d.dateUnknown);
    setExactTime(d.exactTime);
    if (d.organizationId === null || myOrganizations.some((m) => m.organizationId === d.organizationId)) {
      setOrganizationId(d.organizationId);
    }
    setRestoredPhotoCount(d.photoCount);
    setDraftOfferClosed(true);
    setDraftSavedAt(d.savedAt);
  }

  function discardDraft() {
    void clearDeferredDraft(type).catch(() => {});
    // A save still waiting from the last edit must not bring it back; the
    // current form becomes the new starting point (the next edit saves again).
    if (draftTimerRef.current !== null) window.clearTimeout(draftTimerRef.current);
    draftTimerRef.current = null;
    draftBaselineRef.current = JSON.stringify(currentDraft());
    if (draftStorageKey) clearDraft(browserStorage(), draftStorageKey);
    setDraftOfferClosed(true);
    setDraftSavedAt(null);
    setRestoredPhotoCount(0);
  }

  // The post exists now: its draft is done (also stops any pending save).
  function closeDraft() {
    draftClosedRef.current = true;
    void clearDeferredDraft(type).catch(() => {});
    try { sessionStorage.removeItem(POST_FUNNEL_KEY + type); } catch {}
    if (draftStorageKey) clearDraft(browserStorage(), draftStorageKey);
  }

  const draftTime = (at: number) =>
    new Intl.DateTimeFormat(LOCALE_INTL_TAG[t.locale], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at);

  function handleFilesSelected(files: File[]) {
    setError(null);
    const { accepted, rejectedForCount, validationError } = selectNewImages(files, items.length);

    if (accepted.length > 0) {
      // Start the photo step now, while the rest of the form is filled in.
      for (const file of accepted) void prepareImageForUpload(file);
      setItems((prev) => [
        ...prev,
        ...accepted.map((file) => ({
          kind: "new" as const,
          localId: crypto.randomUUID(),
          file,
          previewUrl: URL.createObjectURL(file),
        })),
      ]);
    }

    if (rejectedForCount > 0) {
      setError(t("form.imageLimit", { max: MAX_IMAGES_PER_POST, rejected: rejectedForCount }));
    } else if (validationError) {
      setError(validationError);
    }
  }

  function handleRemoveNewImage(localId: string) {
    setItems((prev) => {
      const target = prev.find((item) => item.kind === "new" && item.localId === localId);
      if (target?.kind === "new") URL.revokeObjectURL(target.previewUrl);
      return prev.filter((item) => !(item.kind === "new" && item.localId === localId));
    });
  }

  // 단계 4 O-2: swap a not-yet-uploaded photo for its masked copy (same slot,
  // same order). The unmasked original was never uploaded; its preview URL is
  // released and the masked file starts the photo step right away.
  function handleReplaceNewImage(localId: string, file: File) {
    const old = items.find((item) => item.kind === "new" && item.localId === localId);
    if (old?.kind !== "new") return;
    void prepareImageForUpload(file);
    const previewUrl = URL.createObjectURL(file);
    URL.revokeObjectURL(old.previewUrl);
    setItems((prev) => prev.map((item) => (item.kind === "new" && item.localId === localId ? { ...item, file, previewUrl } : item)));
  }

  // Phase 11-4D section 9: an *existing* image's delete uses the real
  // per-image endpoint immediately (unlike a newly-picked file, which is
  // just removed from local preview state) -- this always has a real,
  // already-saved post to call it against, since existing items only ever
  // come from initialValues.images (edit mode). Never sends a bare DELETE
  // /api/posts/[id]/image (that clears every image the post has, not just
  // this one) -- `imageId` is what picks the individual-delete behavior
  // instead (see that route's own comment for why this is a query param
  // rather than a separate /images/[imageId] route -- the Hobby plan's
  // 12-Serverless-Function cap, hit by a real Preview deploy).
  async function handleDeleteExistingImage(imageId: number) {
    if (postId === undefined) return;
    setError(null);
    setDeletingExistingId(imageId);
    try {
      const res = await fetch(`/api/posts/${postId}/image?type=${type}&imageId=${imageId}`, { method: "DELETE" });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setError(json.error ?? t("form.imageDeleteFailed"));
        return;
      }
      setItems((prev) => prev.filter((item) => !(item.kind === "existing" && item.id === imageId)));
    } catch {
      setError(t("form.imageDeleteFailed"));
    } finally {
      setDeletingExistingId(null);
    }
  }

  function handleMoveItem(index: number, direction: -1 | 1) {
    setItems((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
    setReordered(true);
  }

  // Phase 11-4D: runs the whole deferred image step against the
  // already-saved post -- uploads every not-yet-attached "new" item
  // (parallel, partial-failure-tolerant per this phase's own spec section
  // 11), attaches whichever of those succeeded in one batched call (the
  // Phase 11-4C `paths` shape), converts each newly-attached item to
  // "existing" in place (so a retry after a partial failure never
  // re-uploads an already-succeeded file), and finally -- only if the user
  // actually touched reorder -- persists the gallery's current order via
  // the reorder endpoint. Existing-image deletion already happened
  // immediately (handleDeleteExistingImage above), so there's nothing left
  // to do for those here.
  // "{time} 이후(약 {minutes}분 뒤)" in the viewer's language and clock.
  function rateLimitMessage(seconds: number): string {
    const at = new Date(Date.now() + seconds * 1000);
    const time = new Intl.DateTimeFormat(LOCALE_INTL_TAG[t.locale], { timeStyle: "short" }).format(at);
    return t("form.rateLimited", { time, minutes: Math.max(1, Math.ceil(seconds / 60)) });
  }

  async function applyImageChanges(id: number): Promise<string | null> {
    const newItems = items.filter((item): item is Extract<GalleryItem, { kind: "new" }> => item.kind === "new");
    const attachedByLocalId = new Map<string, { id: number; imageUrl: string }>();
    let uploadFailedCount = 0;
    let processingFailed = false;
    let rateLimitedSeconds = 0;

    if (newItems.length > 0) {
      const uploadResults = await Promise.allSettled(
        newItems.map(async (item) => ({ localId: item.localId, ...(await uploadPostImage(type, id, item.file)) })),
      );

      const succeeded: { localId: string; path: string }[] = [];
      for (const result of uploadResults) {
        if (result.status === "fulfilled") succeeded.push(result.value);
        else {
          uploadFailedCount++;
          if (result.reason instanceof ImageProcessingError) processingFailed = true;
          if (result.reason instanceof UploadRateLimitedError) {
            rateLimitedSeconds = Math.max(rateLimitedSeconds, result.reason.retryAfterSeconds);
          }
        }
      }

      if (succeeded.length > 0) {
        try {
          const res = await fetch(`/api/posts/${id}/image?type=${type}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ paths: succeeded.map((s) => s.path) }),
          });
          if (!res.ok) {
            const json = await res.json().catch(() => ({}));
            return json.error ?? t("form.imageAttachFailed");
          }
          const json = await res.json();
          const createdImages: { id: number; imageUrl: string }[] = json.data.images;
          succeeded.forEach((s, i) => attachedByLocalId.set(s.localId, createdImages[i]));
        } catch {
          return t("form.imageAttachFailed");
        }
      }

      setItems((prev) =>
        prev.map((item) => {
          if (item.kind !== "new") return item;
          const attached = attachedByLocalId.get(item.localId);
          if (!attached) return item;
          URL.revokeObjectURL(item.previewUrl);
          return { kind: "existing" as const, id: attached.id, url: attached.imageUrl };
        }),
      );
    }

    if (reordered) {
      const finalIds = resolveFinalImageIds(items, attachedByLocalId);
      if (finalIds.length >= 2) {
        try {
          // Same endpoint as attach/delete above -- see .../image/route.ts's
          // own comment for why reorder is PATCH here instead of a
          // separate /images route (the Hobby plan's 12-Serverless-Function
          // cap, hit by a real Preview deploy).
          const res = await fetch(`/api/posts/${id}/image?type=${type}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ imageIds: finalIds }),
          });
          if (!res.ok) {
            const json = await res.json().catch(() => ({}));
            return json.error ?? t("form.imageOrderFailed");
          }
        } catch {
          return t("form.imageOrderFailed");
        }
      }
      setReordered(false);
    }

    const partialFailure = formatPartialUploadFailureMessage(newItems.length, uploadFailedCount);
    // Upload limit hit: say exactly when to retry. The photos that didn't
    // go up stay in the gallery for "사진 다시 시도".
    if (partialFailure && rateLimitedSeconds > 0) return `${partialFailure} ${rateLimitMessage(rateLimitedSeconds)}`;
    return partialFailure && processingFailed ? `${partialFailure} ${t("image.processFailed")}` : partialFailure;
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || !deferredReady) return;
    if (createdAlready) {
      await handleRetryImage();
      return;
    }
    // 보관 상태 is optional, but a chosen 기타 needs its text (or unselecting).
    if (type === "found" && custody?.state === "OTHER" && !custody.note?.trim()) {
      setCustodyError(t("form.custody.otherRequired"));
      custodyNoteRef.current?.focus();
      return;
    }
    setCustodyError(null);
    submittingRef.current = true;
    setError(null);
    setPending(true);

    // Capture before any asynchronous work or navigation.
    const formData = new FormData(event.currentTarget);
    if (postId === undefined) {
      await trackPostFunnel(funnelRef.current, "start");
      await trackPostFunnel(funnelRef.current, "submit");
      try {
        await saveDeferredDraft(type, draftOwnerId, { ...currentDraft(), savedAt: Date.now() }, items.filter((item): item is Extract<GalleryItem, { kind: "new" }> => item.kind === "new").map(item => item.file), true);
      } catch {
        // A guest must not be sent away when the photos cannot be recovered.
        if (draftOwnerId === null) {
          setError(t("form.deferred.storageFailed"));
          setPending(false); submittingRef.current = false; return;
        }
      }
      try {
        const owner = await preparePostSubmission(type);
        if (owner === null) {
          sessionStorage.setItem("mju-find:deferred-login-board", type);
          router.push(`/login?reason=write&callbackUrl=${encodeURIComponent(`/${type}/new`)}`);
          setPending(false); submittingRef.current = false; return;
        }
        if (owner !== draftOwnerId) {
          // Login completed in another tab: re-render and restore under the
          // verified account, then require another explicit submit.
          router.refresh();
          setPending(false); submittingRef.current = false; return;
        }
      } catch {
        setError(t("common.networkError"));
        setPending(false); submittingRef.current = false; return;
      }
    }
    const title = String(formData.get("title") ?? "");
    const description = String(formData.get("description") ?? "");
    // Phase P-5: null (never an empty string or a "미상" placeholder) when
    // the poster toggled 위치/시간 미상 -- read from this component's own
    // toggle state, not from the (disabled, so browser-excluded anyway)
    // form field, so this is correct regardless of that native behavior.
    const location = locationUnknown ? null : String(formData.get("location") ?? "");
    const dateValue = dateUnknown ? null : String(formData.get("date") ?? "");
    const timeValue = dateUnknown || timeUnknown ? null : String(formData.get("time") ?? "");

    const isEdit = postId !== undefined;
    // The date and time are one fact on the server (lostDate + lostAt), so
    // they're always sent together -- on edit, only when either changed.
    const dateTimeChanged =
      !isEdit || dateValue !== initialValues?.dateValue || timeValue !== initialValues?.timeValue;

    const body = {
      type,
      // 보관 상태: sent on create only when chosen; on edit only when changed --
      // null when the finder cleared what the post had. Untouched, an older
      // post's custody (PLANNED etc.) is left exactly as stored.
      ...(type === "found" &&
        (isEdit
          ? JSON.stringify(custody) !== JSON.stringify(initialCustody) && { custody }
          : custody && { custody })),
      ...fieldIfChanged(isEdit, "title", title, initialValues?.title),
      ...fieldIfChanged(isEdit, "description", description, initialValues?.description),
      // 카테고리 대분류-소분류: categoryCode/subcategory only; the server
      // derives the legacy `category` from them (dual-write, see
      // posts/categoryWrite.ts). On edit, only sent when the selection changed.
      ...categoryBodyFields(isEdit, categoryValue, initialCategory),
      ...fieldIfChanged(isEdit, "location", location, initialValues?.location),
      // Not a form field (see the toggle-button group below, same reason
      // `type` itself is added directly rather than read from FormData) --
      // tracked in this component's own `campus` state instead.
      ...fieldIfChanged(isEdit, "campus", campus, initialValues?.campus),
      ...(dateTimeChanged && { [DATE_FIELD[type]]: dateValue, [TIME_FIELD[type]]: timeValue }),
      // Phase 12-7 §4: now genuinely editable -- same fieldIfChanged
      // pattern as every other field above, so an edit that didn't touch
      // 게시 주체 omits organizationId entirely (server-side: "leave
      // attribution unchanged", see updateLostPost/updateFoundPost's own
      // comment) rather than re-validating membership on every unrelated
      // edit.
      ...fieldIfChanged(isEdit, "organizationId", organizationId, initialValues?.organizationId),
    };

    const url = postId ? `/api/posts/${postId}?type=${type}` : "/api/posts";
    const method = postId ? "PATCH" : "POST";

    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json", ...(postId === undefined && funnelRef.current ? { "X-Post-Funnel": JSON.stringify(funnelRef.current) } : {}) },
        body: JSON.stringify(body),
      });
      const json = await res.json();

      if (!res.ok) {
        // Nothing is cleared on failure -- every field and photo stays in
        // the form. A rate limit shows the real time it lifts.
        setError(
          res.status === 429 && typeof json.retryAfterSeconds === "number"
            ? rateLimitMessage(json.retryAfterSeconds)
            : (json.error ?? t("form.requestFailed")),
        );
        setPending(false);
        submittingRef.current = false;
        return;
      }

      const id = postId ?? json.data.id;
      setSavedPostId(id);
      if (postId === undefined) {
        try { sessionStorage.setItem(`mju-find:post-receipt:${type}`, JSON.stringify({ id, owner: draftOwnerId, expires: Date.now() + 86400000 })); } catch {}
      }
      if (postId === undefined) {
        // Persist the receipt before uploading: a refresh must retry only the
        // photos, never create a second post with the same draft.
        try { await saveDeferredDraft(type, draftOwnerId, { ...currentDraft(), createdPostId: id, savedAt: Date.now() }, items.filter((item): item is Extract<GalleryItem, { kind: "new" }> => item.kind === "new").map(item => item.file)); } catch {}
      }

      const imageError = await applyImageChanges(id);
      if (imageError) {
        // The post itself was already saved successfully -- only the
        // image step failed, so this isn't treated as a full failure.
        // savedPostId being set now is what makes the error banner below
        // render the "다시 시도"/게시물로 이동 actions instead of plain text.
        setError(imageError);
        setPending(false);
        submittingRef.current = false;
        return;
      }

      // Phase 11-2: `created=1` only on an actual creation (postId is the
      // component's own prop, undefined in create mode, set in edit mode)
      // -- see post/[id]/page.tsx's own comment on what this turns on
      // (the "게시글이 등록되었습니다" banner + PendingRecommendations
      // polling), both purely cosmetic and both skipped on an edit.
      if (postId === undefined) closeDraft();
      router.push(`/post/${id}?type=${type}${postId === undefined ? "&created=1" : ""}`);
      try { sessionStorage.removeItem(`mju-find:post-receipt:${type}`); } catch {}
      router.refresh();
    } catch {
      setError(t("common.networkError"));
      setPending(false);
      submittingRef.current = false;
    }
  }

  // Phase G-2: re-runs just the image step against the already-saved post
  // (savedPostId), reusing whatever's still left in `items` -- no need to
  // resubmit title/description/etc, which are already saved. Phase 11-4D:
  // any "new" item that already got uploaded+attached on a previous attempt
  // was already converted to "existing" in place (see applyImageChanges),
  // so a retry only re-uploads the files that actually failed last time --
  // never a Storage object that's already sitting on the post. On success,
  // proceeds exactly like a normal submit (navigate to the post); on
  // failure, the same error banner + retry stays up so the user can try
  // again or leave via the link below without losing their place.
  async function handleRetryImage() {
    if (savedPostId === null || submittingRef.current) return;
    submittingRef.current = true;
    setPending(true);
    setError(null);

    const imageError = await applyImageChanges(savedPostId);
    if (imageError) {
      setError(imageError);
      setPending(false);
      submittingRef.current = false;
      return;
    }

    if (postId === undefined) closeDraft();
    router.push(`/post/${savedPostId}?type=${type}${postId === undefined ? "&created=1" : ""}`);
    try { sessionStorage.removeItem(`mju-find:post-receipt:${type}`); } catch {}
    router.refresh();
  }

  // 사진 우선 (단계 4 O-1): a found item registered in a batch (연속 등록) or
  // by someone who can post for an organization starts from its photos --
  // the quickest thing to take at a desk -- with the masking reminder next
  // to them. Everything else keeps its order; nothing is skipped.
  // 사진 먼저 (단계 4 X-1): the same order for anyone registering a found item
  // from a phone or tablet -- camera → photo → the rest (photoFirstDevice).
  const photoFirst = type === "found" && postId === undefined && (nextDefaults !== null || myOrganizations.length > 0 || photoFirstDevice);
  const photoSection = (
    <section className="flex flex-col gap-4 rounded-card border border-border bg-card p-5" data-photo-section>
      <h2 className="text-sm font-semibold text-foreground">
        {t("form.photos")} <span className="font-normal text-muted-foreground">{t("form.photosOptional")}</span>
      </h2>
      {photoFirst && <p className="text-sm text-foreground" data-photo-first-hint>{t("form.photoFirstHint")}</p>}
      {/* 짧은 한 줄 + 펼치면 가릴 정보 전체(form.photoPrivacyNotice, 그대로). */}
      <details className="group text-xs leading-relaxed text-muted-foreground">
        <summary className="flex min-h-8 cursor-pointer list-none flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
          <span className="text-foreground">{t("form.photoPrivacyShort")}</span>
          <span className="inline-flex items-center gap-0.5 font-medium whitespace-nowrap text-primary">
            {t("form.photoPrivacyMore")}
            <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-open:rotate-90" aria-hidden />
          </span>
        </summary>
        <p className="mt-1.5">{t("form.photoPrivacyNotice").replace(/^\p{Extended_Pictographic}\uFE0F?\s*/u, "")}</p>
      </details>
      <PostImageManager
        items={items}
        disabled={pending}
        deletingExistingId={deletingExistingId}
        onFilesSelected={handleFilesSelected}
        onRemoveNew={handleRemoveNewImage}
        onReplaceNew={handleReplaceNewImage}
        onDeleteExisting={handleDeleteExistingImage}
        onMove={handleMoveItem}
      />
    </section>
  );

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      // React's onChange, never the native onInput: a <select>
      // fires `input`
      // before `change`, and re-rendering on `input` put a controlled select
      // (카테고리) back to its old value before its own onChange ran -- the
      // choice never stuck. onChange runs in the same update as the field's own.
      onChange={postId === undefined ? () => { setDraftTick((n) => n + 1); void trackPostFunnel(funnelRef.current, "start"); } : undefined}
      className="flex flex-col gap-5"
    >
      {pendingDraft && (
        <div role="status" className="flex flex-col gap-2 rounded-card border border-primary/30 bg-primary-muted px-4 py-3 text-sm">
          <p className="text-foreground">{t("draft.found", { time: draftTime(pendingDraft.savedAt) })}</p>
          {pendingDraft.photoCount > 0 && (
            <p className="text-xs text-muted-foreground">{t("draft.photosNote", { count: pendingDraft.photoCount })}</p>
          )}
          <p className="text-xs text-muted-foreground">{t("draft.replaceNote")}</p>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={restoreDraft}>
              {t("draft.restore")}
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={discardDraft}>
              {t("draft.discard")}
            </Button>
          </div>
        </div>
      )}
      {error &&
        (savedPostId === null ? (
          <p className="rounded-card border border-destructive/30 bg-destructive-muted px-4 py-2.5 text-sm text-destructive">
            {error}
          </p>
        ) : (
          // Phase G-2: the post row itself is already saved at this point
          // (only the image step failed) -- this replaces the old
          // one-sentence-of-prose banner with the two things the user
          // actually needs: what to do right now (재시도, reusing the same
          // file already selected below) and where to go instead if they'd
          // rather not (게시물 페이지로 이동, where PostImageManager is
          // available again on the edit form).
          <div className="flex flex-col gap-2 rounded-card border border-destructive/30 bg-destructive-muted px-4 py-3 text-sm text-destructive">
            <p>{t("form.savedButImageFailed", { error })}</p>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="secondary" size="sm" onClick={handleRetryImage} disabled={pending}>
                {pending ? t("form.retrying") : t("form.retryPhotos")}
              </Button>
              <Link href={`/post/${savedPostId}/edit?type=${type}`} className="text-sm font-medium underline">
                {t("form.goToEdit")}
              </Link>
            </div>
          </div>
        ))}

      {/* 연속 등록: says what came over from the previous post (and that
          the item itself starts empty), so nothing is assumed silently. */}
      {nextDefaults && (
        <p className="rounded-card bg-primary-muted px-4 py-2.5 text-sm text-primary" data-next-post-notice>
          {t(carriedCustody ? "form.nextPostNotice.custody" : "form.nextPostNotice")}
        </p>
      )}

      {photoFirst && photoSection}

      <section className="flex flex-col gap-4 rounded-card border border-border bg-card p-5">
        <h2 className="text-sm font-semibold text-foreground">{t("form.basicInfo")}</h2>

        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium text-foreground">
            {t("form.title")}
            <RequiredMark />
          </span>
          <input
            name="title"
            type="text"
            required
            maxLength={POST_TITLE_MAX_LENGTH}
            placeholder={t(TITLE_PLACEHOLDER_KEY[type])}
            defaultValue={initialValues?.title}
            onChange={(event) => setTitleText(event.target.value)}
            disabled={fieldsLocked}
            className={FIELD_CLASS}
          />
        </label>

        <div className="flex flex-col gap-1.5 text-sm">
          <label className="flex flex-col gap-1.5">
            <span className="font-medium text-foreground">
              {t("form.description")}
              <RequiredMark />
            </span>
            <textarea
              name="description"
              required
              rows={5}
              maxLength={POST_DESCRIPTION_MAX_LENGTH}
              placeholder={t(DESCRIPTION_PLACEHOLDER_KEY[type])}
              defaultValue={initialValues?.description}
              onChange={(event) => setDescriptionText(event.target.value)}
              disabled={fieldsLocked}
              aria-describedby={type === "found" ? "found-description-hint" : undefined}
              className={FIELD_CLASS}
            />
          </label>
          {type === "found" && (
            <p id="found-description-hint" className="text-xs text-muted-foreground">
              {t("form.found.descriptionHint")}
            </p>
          )}
        </div>

      </section>

      {/* Phase 12-8 §1: 개인/단체 토글 + (단체 선택 시) 대표 단체 드롭다운 --
          shown in both create and edit mode (Phase 12-7 already allows
          editing 게시 주체; this phase only changes the selector's shape).
          A user with no ACTIVE-organization membership (and, in edit
          mode, whose post isn't currently attributed to some other
          organization) sees nothing new here -- PostAsSelector itself
          renders null in that case. */}
      {(myOrganizations.length > 0 || initialValues?.organizationId != null) && (
        <section className="flex flex-col gap-3 rounded-card border border-border bg-card p-5">
          <h2 className="text-sm font-semibold text-foreground">{t("form.attribution")}</h2>
          <PostAsSelector
            organizations={myOrganizations}
            value={organizationId}
            onChange={setOrganizationId}
            disabled={fieldsLocked}
            currentOrganizationIfUnlisted={
              initialValues?.organizationId != null
                ? { organizationId: initialValues.organizationId, organizationName: initialValues.organizationName ?? t("form.unknownOrganization") }
                : null
            }
          />
        </section>
      )}

      <section className="flex flex-col gap-4 rounded-card border border-border bg-card p-5">
        <h2 className="text-sm font-semibold text-foreground">{t("form.classification")}</h2>

        <CategoryPicker
          value={categoryValue}
          onChange={(next) => {
            setCategoryValue(next);
            if (type === "lost" && next.categoryCode !== categoryValue.categoryCode) {
              const pruned = pruneDetailsForCategory(descriptionText, next.categoryCode);
              if (pruned !== descriptionText) {
                setFieldValue("description", pruned);
                setDescriptionText(pruned);
              }
            }
          }}
          required={!(postId !== undefined && initialCategory.categoryCode === null)}
          legacyUnmapped={initialCategory.legacyUnmapped}
          title={titleText}
          description={descriptionText}
          disabled={fieldsLocked}
        />

        {type === "lost" && (
          <DetailChips
            categoryCode={categoryValue.categoryCode}
            description={descriptionText}
            maxLength={POST_DESCRIPTION_MAX_LENGTH}
            disabled={fieldsLocked}
            onChange={(next) => {
              setFieldValue("description", next);
              setDescriptionText(next);
            }}
          />
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5 text-sm">
            {/* Plain <span>, not a <label> -- these buttons don't label or
                control a native form field, `campus` is submitted directly
                from this component's own state (see handleSubmit) instead
                of via FormData. Each button still renders with a real
                "button" role, and aria-pressed reports which one is
                selected -- exactly one, always (no deselect-to-none), now
                that campus is required. */}
            <span className="font-medium text-foreground">
              {t("form.campus")}
              <RequiredMark />
            </span>
            {/* wraps: a long campus name (fr "Campus des sciences naturelles")
                must never run past a 320px screen */}
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("form.campusSelect")}>
              {CAMPUSES.map((c) => {
                const key = campusLabelKey(c);
                return (
                  <Button
                    key={c}
                    type="button"
                    variant={campus === c ? "primary" : "secondary"}
                    size="sm"
                    aria-pressed={campus === c}
                    disabled={fieldsLocked}
                    onClick={() => { campusTouchedRef.current = true; setCampus(c); }}
                    className="h-auto min-h-9 max-w-full px-3 py-1.5 text-xs leading-tight whitespace-normal"
                  >
                    {key ? t(key) : c}
                  </Button>
                );
              })}
            </div>
            {postId === undefined && !nextDefaults && (
              <label className="mt-1 flex flex-col gap-1 text-xs text-muted-foreground">
                <span>{t("form.campusDepartment")}</span>
                <select
                  value={department}
                  disabled={fieldsLocked}
                  onChange={(e) => chooseDepartment(e.target.value)}
                  className="h-9 w-full max-w-xs rounded-md border border-border bg-background px-2 text-sm text-foreground"
                >
                  <option value="">{t("form.campusDepartmentNone")}</option>
                  {DEPARTMENT_OPTIONS.map((d) => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
                <span>{t("form.campusDepartmentHint")}</span>
              </label>
            )}
          </div>
        </div>
      </section>

      {/* Phase 3-A: 장소 -> 날짜·시간 -> (습득물) 보관 상태, in the order a finder
          remembers them. */}
      <section className="flex flex-col gap-4 rounded-card border border-border bg-card p-5">
        <h2 className="text-sm font-semibold text-foreground">{t(type === "found" ? "form.section.placeTime.found" : "form.section.placeTime.lost")}</h2>

        <div className="flex flex-col gap-2 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              {t(LOCATION_LABEL_KEY[type])}
              {!locationUnknown && <RequiredMark />}
            </span>
            {/* 장소·날짜 입력 UX: 모름 is the default and a clear two-way
                choice. Switching to 모름 only hides the input -- whatever was
                typed is kept and comes back. */}
            <KnownToggle
              unknown={locationUnknown}
              disabled={fieldsLocked}
              label={t(LOCATION_LABEL_KEY[type])}
              onChange={(unknown) => {
                setLocationUnknown(unknown);
                setLocationMenuOpen(false);
              }}
            />
          </div>
          {/* The place it was lost/found -- not where it's kept now. */}
          <p className="text-xs leading-relaxed text-muted-foreground">{t(LOCATION_HELP_KEY[type])}</p>
          {/* Phase P-2: the popover now follows the `campus` toggle above
              (getLocationSuggestions(campus)) instead of always listing
              every campus's buildings under its own heading -- switching
              캠퍼스 immediately changes what this shows, since campus is
              plain React state read fresh on every render, no extra effect
              needed. Free-text entry is untouched: the input itself is
              unchanged (same name/required/maxLength/ref), so typing
              directly still works exactly as before whether or not the
              popover is ever opened, and an already-typed value is never
              cleared by a campus change. */}
          <div ref={locationMenuRef} className={`relative flex gap-2 ${locationUnknown ? "hidden" : ""}`}>
            <input
              ref={locationInputRef}
              name="location"
              type="text"
              required={!locationUnknown}
              maxLength={200}
              placeholder={t("form.locationPlaceholder")}
              defaultValue={initialValues?.location ?? undefined}
              disabled={fieldsLocked || locationUnknown}
              onChange={(event) => setLocationTyped(event.target.value)}
              className={`${FIELD_CLASS} flex-1`}
            />
            <button
              type="button"
              disabled={fieldsLocked || locationUnknown}
              onClick={() => setLocationMenuOpen((open) => !open)}
              aria-haspopup="menu"
              aria-expanded={locationMenuOpen}
              aria-label={t("form.suggestedPlacesOpen", { campus: campusKey ? t(campusKey) : campus })}
              className="shrink-0 rounded-lg border border-border px-3 text-xs font-medium text-muted-foreground transition-colors hover:border-primary hover:text-primary disabled:opacity-60"
            >
              {t("form.suggestedPlaces")}
            </button>

            {locationMenuOpen && (
              <div
                role="menu"
                className="absolute top-full right-0 z-10 mt-1 max-h-80 w-64 overflow-y-auto rounded-card border border-border bg-card p-3 shadow-lg"
              >
                <span className="mb-1.5 block text-xs font-semibold text-foreground">{campusKey ? t(campusKey) : campus}</span>
                <div className="flex flex-wrap gap-1.5">
                  {getLocalizedLocationSuggestions(campus, t.locale).map((place) => (
                    <button
                      key={place.value}
                      type="button"
                      onClick={() => {
                        if (locationInputRef.current) {
                          locationInputRef.current.value = place.value;
                          locationInputRef.current.focus();
                        }
                        setLocationTyped(place.value);
                        setLocationMenuOpen(false);
                      }}
                      className="rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:border-primary hover:text-primary"
                    >
                      {place.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          {/* N-3: 입력 중 건물 추천. 누르면 건물 이름으로 바꾸고, 사용자가
              적은 층·호실 같은 나머지 글은 버리지 않고 뒤에 붙인다. */}
          {!locationUnknown && buildingHints.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5" data-building-hints>
              <span className="text-xs text-muted-foreground">{t("form.buildingHint")}</span>
              {buildingHints.map((building) => (
                <button
                  key={building}
                  type="button"
                  disabled={fieldsLocked}
                  onClick={() => {
                    const next = withBuilding(locationTyped, building);
                    setFieldValue("location", next);
                    setLocationTyped(next);
                    locationInputRef.current?.focus();
                  }}
                  className="min-h-11 rounded-full border border-border px-3 py-1 text-xs text-muted-foreground transition-colors hover:border-primary hover:text-primary"
                >
                  {getLocalizedLocationSuggestions(campus, t.locale).find((p) => p.value === building)?.label ?? building}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-2 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              {t(DATE_LABEL_KEY[type])}
              {!dateUnknown && <RequiredMark />}
            </span>
            <KnownToggle unknown={dateUnknown} disabled={fieldsLocked} label={t(DATE_LABEL_KEY[type])} onChange={setDateUnknown} />
          </div>
          {/* Date first (year-month-day); the exact time is a separate,
              opt-in step and stays disabled until asked for. Inputs are
              full width so the native mobile pickers are easy to hit. */}
          <div className={`flex flex-col gap-2 ${dateUnknown ? "hidden" : ""}`}>
            <input
              name="date"
              type="date"
              aria-label={t(DATE_LABEL_KEY[type])}
              required={!dateUnknown}
              defaultValue={initialValues?.dateValue ?? defaultNow.slice(0, 10)}
              disabled={fieldsLocked || dateUnknown}
              className={`${FIELD_CLASS} w-full`}
            />
            <label className="flex w-fit items-center gap-2 py-1 text-sm text-muted-foreground">
              <input
                type="checkbox"
                className="size-4"
                checked={exactTime}
                onChange={(event) => setExactTime(event.target.checked)}
                disabled={fieldsLocked || dateUnknown}
              />
              {t("form.addExactTime")}
            </label>
            <input
              name="time"
              type="time"
              aria-label={t("form.exactTime")}
              required={!dateUnknown && exactTime}
              defaultValue={initialValues?.timeValue ?? defaultNow.slice(11, 16)}
              disabled={fieldsLocked || dateUnknown || !exactTime}
              className={`${FIELD_CLASS} w-full`}
            />
          </div>
        </div>
      </section>

      {type === "found" && (
        <section className="flex flex-col gap-2 rounded-card border border-border bg-card p-5">
          <CustodyFields
            value={custody}
            onChange={(next) => {
              setCustody(next);
              if (custodyError) setCustodyError(null);
            }}
            campus={campus}
            institutions={custodyInstitutions}
            disabled={fieldsLocked || Boolean(initialValues?.custody?.confirmedAt)}
            error={custodyError}
            noteRef={custodyNoteRef}
          />
          {initialValues?.custody?.confirmedAt && <p className="text-xs text-muted-foreground">{t("form.custody.locked")}</p>}
        </section>
      )}

      {!photoFirst && photoSection}

      {draftStorageKey && !createdAlready && (draftSavedAt !== null || restoredPhotoCount > 0) && (
        <div className="flex flex-col gap-1 text-xs text-muted-foreground" aria-live="polite">
          {restoredPhotoCount > 0 && <p>{t("draft.photosNote", { count: restoredPhotoCount })}</p>}
          {draftSavedAt !== null && (
            <p className="flex flex-wrap items-center gap-x-2">
              <span>{t("draft.saved", { time: draftTime(draftSavedAt) })}</span>
              <button type="button" onClick={discardDraft} className="font-medium text-primary underline-offset-2 hover:underline">
                {t("draft.clear")}
              </button>
            </p>
          )}
          <p>{t("draft.privacyNote")}</p>
        </div>
      )}

      {/* 등록 전 유의사항: collapsed into one line next to the submit button so
          the fields come first. Nothing is dropped: the key points and the
          full legal text (form.foundLegalNotice / form.lostRewardNotice,
          unchanged) are all inside. Errors and required fields never live
          here. */}
      <details className="group rounded-lg border border-border text-xs leading-relaxed text-muted-foreground">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3.5 py-2.5 font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
          {t("form.notice.title")}
          <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
        </summary>
        <div className="flex flex-col gap-2 border-t border-border px-3.5 py-3">
          <ul className="flex list-disc flex-col gap-1 pl-4">
            {type === "found" ? (
              <li>{t("form.found.noticeHandover")}</li>
            ) : (
              <>
                <li>{t("form.lostRewardPrivacyNotice")}</li>
                <li>{t("form.lost.noticeReward")}</li>
              </>
            )}
          </ul>
          <p className="font-medium text-foreground">{t(type === "found" ? "form.found.noticeMore" : "form.lost.noticeMore")}</p>
          {(type === "found" ? (["form.foundLegalNotice"] as const) : (["form.lostRewardNotice"] as const)).map((key) => (
            <p key={key}>{t(key).replace(/^\p{Extended_Pictographic}\uFE0F?\s*/u, "")}</p>
          ))}
        </div>
      </details>

      {postId === undefined && draftOwnerId === null && <p className="text-xs text-muted-foreground">{t("form.deferred.notice")}</p>}
      {draftStorageFailed && <p role="status" className="text-xs text-muted-foreground">{t("form.deferred.storageFailed")}</p>}
      <Button type="submit" disabled={pending || !deferredReady} className="w-full sm:w-auto sm:self-start">
        {pending
          ? t("form.saving")
          : postId
            ? t("form.update")
            : createdAlready
              ? t("form.retryPhotos")
              : t("form.create")}
      </Button>
    </form>
  );
}

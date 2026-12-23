// App shell
export { WebGameApp, WebGameProviders, WebGameRoutes } from "./WebGameApp";
export type { WebGameAppProps } from "./WebGameApp";

// API
export { ApiClient, ApiError, isApiError, buildQuery, resolveApiUrl, parseRetryAfter, rateLimitMessage, KEEPALIVE_MAX_BODY_BYTES, toWebSocketUrl } from "./api/client";
export type { ApiClientOptions } from "./api/client";
export {
  normalizeComment,
  normalizeThread,
  normalizeCommentListPage,
  commentPermalink,
  isF017CommentPage,
  isF020CommentPage,
  normalizeCommentSettings,
  normalizeCommentSettingsView,
  slowModeInterval,
  slowModeShort,
  formatWait,
  COMMENT_MODES,
  SLOW_MODE_SECS,
  readCommentSort,
  writeCommentSort,
  COMMENT_SORT_STORAGE_KEY,
} from "./api/comments";
export type { RawComment, RawCommentThread, RawCommentListPage } from "./api/comments";
export type * from "./api/types";

// Contexts / hooks
export { ConfigProvider, useConfig, usePlatform, useApi, useResolveUrl } from "./context/config";
export type { WebGameConfig, PlatformConfig, OsNotifications } from "./context/config";
export { NotificationsProvider, useNotifications } from "./context/notifications";
export type { NotificationsState, NotificationsProviderProps } from "./context/notifications";
export { AuthProvider, useAuth, TOKEN_STORAGE_KEY, readStoredToken } from "./context/auth";
export type { AuthState } from "./context/auth";
export { TOAST_ACTION_MIN_MS, TOAST_RESUME_MIN_MS, ToastProvider, toastDuration, useToast } from "./context/toast";
export type { ToastApi, ToastInput, ToastKind } from "./context/toast";

// Components
export {
  GamePlayer,
  GAME_IFRAME_SANDBOX,
  GAME_SAVE_MAX_BYTES,
  gameSaveKey,
  readGameSave,
  writeGameSave,
  clearGameSave,
  hasGameSave,
  discardPendingCloudSave,
  CLOUD_LOAD_TIMEOUT_MS,
  CLOUD_SAVE_DEBOUNCE_MS,
  GAME_LEADERBOARD_CACHE_MS,
  GAME_LEADERBOARD_THROTTLE_MAX,
  GAME_LEADERBOARD_THROTTLE_WINDOW_MS,
  CONTROLS_HINT_MS,
  netChipText,
  inviteLink,
} from "./components/GamePlayer";
export { FavoritesProvider, FavoriteButton, useFavorites } from "./components/Favorite";
export type { FavoriteButtonProps, FavoriteState, FavoritesApi } from "./components/Favorite";
export { FollowProvider, FollowButton, useFollows } from "./components/Follow";
export type { FollowButtonProps, FollowState, FollowsApi } from "./components/Follow";
export { FeedItem, FeedItemSkeleton, FEED_ITEM_KINDS, isKnownFeedItem, feedScoreDisplay } from "./components/FeedItem";
export type { FeedItemProps } from "./components/FeedItem";
export { AchievementIcon, GameAchievements, RecentAchievements } from "./components/Achievements";
export { ReportDialog, ReportButton, REPORT_REASONS, useReportPrompt } from "./components/Report";
export type { ReportDialogProps } from "./components/Report";
export { PlaysChart, niceMax } from "./components/PlaysChart";
export type { PlaysChartProps } from "./components/PlaysChart";
// F005: screenshots
export {
  PLAYER_SCREENSHOT_EVENT,
  launderImage,
  fitImageForUpload,
  screenshotFileName,
  sanitizeScreenshotCaption,
  browserImageCodec,
  SCREENSHOT_MAX_BLOB_BYTES,
  SCREENSHOT_CAPTION_MAX,
  SCREENSHOT_MAX_SIDE,
  SCREENSHOT_MAX_PIXELS,
  SCREENSHOT_MIN_UPLOAD_SIDE,
  SCREENSHOT_UPLOAD_MAX_BYTES,
  readImageHeader,
  sniffImage,
  imageDimensionsOk,
  isBelowUploadMinimum,
} from "./screenshot";
export type { ImageCodec, DecodedImage, LaunderedImage, ImageHeader } from "./screenshot";
export {
  useScreenshotCapture,
  SCREENSHOT_REQUEST_TIMEOUT_MS,
  SCREENSHOT_SHARE_INTERVAL_MS,
  SCREENSHOT_SHARE_MAX_PER_MOUNT,
  SCREENSHOT_TRAY_MAX,
} from "./components/useScreenshotCapture";
export type { ScreenshotItem, ScreenshotCapture, ScreenshotCaptureOptions } from "./components/useScreenshotCapture";
export { ScreenshotTray } from "./components/ScreenshotTray";
export type { ScreenshotTrayProps } from "./components/ScreenshotTray";
export { ScreenshotDialog, SCREENSHOTS_CHANGED_EVENT, screenshotErrorMessage } from "./components/ScreenshotDialog";
export type { ScreenshotDialogProps, ScreenshotDialogGame } from "./components/ScreenshotDialog";
export { ScreenshotGallery, SCREENSHOT_GALLERY_PER_PAGE, pagesForOffset } from "./components/ScreenshotGallery";
export type { ScreenshotGalleryProps } from "./components/ScreenshotGallery";
export { ScreenshotLightbox } from "./components/ScreenshotLightbox";
export type { ScreenshotLightboxProps } from "./components/ScreenshotLightbox";
export { ProfileScreenshots, PROFILE_SCREENSHOTS_PER_PAGE } from "./components/ProfileScreenshots";
export type { ProfileScreenshotsProps } from "./components/ProfileScreenshots";

// F009: controls and remapping
export {
  PLAYER_CONTROLS_EVENT,
  BINDABLE_KEYS,
  GAMEPAD_BUTTON_NAMES,
  MAX_ACTIONS,
  MAX_ACTION_KEYS,
  MAX_ACTION_GAMEPAD,
  ACTION_NAME_MAX,
  CONTROLS_HINT_MAX,
  CONTROLS_OVERRIDES_MAX_BYTES,
  ACTION_ID_PATTERN,
  isBindableKey,
  isBindableKeyboardCode,
  isGamepadButton,
  keyLabel,
  gamepadLabel,
  validateActions,
  formatActionsProblem,
  problemsForAction,
  normalizeActions,
  normalizeControlsHint,
  hasControls,
  sanitizeOverrides,
  pruneOverrides,
  sanitizeGamepadOverrides,
  sanitizeBindings,
  pruneGamepadOverrides,
  pruneBindings,
  emptyBindings,
  isEmptyBindings,
  sameBindings,
  readBindings,
  readUnsynced,
  writeBindings,
  subscribeBindings,
  useStoredBindings,
  controlsParkedKey,
  parkOtherUsersChange,
  takeParkedChange,
  effectiveActions,
  isActionChanged,
  findConflicts,
  hasCtrlShortcutRisk,
  controlsStorageKey,
  controlsHintedKey,
  readOverrides,
  writeOverrides,
  subscribeOverrides,
  useStoredOverrides,
  takeControlsHint,
  useKeyboardLayout,
  controlsMessage,
} from "./controls";
export type { ActionsProblem, ControlsMessage } from "./controls";
export { ControlsPanel } from "./components/ControlsPanel";
export type { ControlsPanelProps, ControlsSyncState } from "./components/ControlsPanel";
// F016: gamepad remapping and synced bindings
export { startGamepadCapture, STANDARD_GAMEPAD_BUTTONS } from "./gamepadCapture";
export type { GamepadCaptureMessage, GamepadCaptureOptions, GamepadLike } from "./gamepadCapture";
export { GamepadCaptureButton, GAMEPAD_CAPTURE_TIMEOUT_MS } from "./components/GamepadCaptureButton";
export type { GamepadCaptureButtonProps } from "./components/GamepadCaptureButton";
export { useControlsSync, CONTROLS_SYNC_DEBOUNCE_MS } from "./controlsSync";
export type { ControlsSync, ControlsSyncApi } from "./controlsSync";
export { KeyCaptureButton, KEY_CAPTURE_TIMEOUT_MS } from "./components/KeyCaptureButton";
export type { KeyCaptureButtonProps } from "./components/KeyCaptureButton";
export { ControlsSummary } from "./components/ControlsSummary";
export type { ControlsSummaryProps } from "./components/ControlsSummary";
export { usePauseReasons } from "./components/usePauseReasons";
export type { PauseReason } from "./components/usePauseReasons";

// Studio
export { createZip, createZipAsync, canDeflateRaw, crc32 } from "./studio/zip";
export type { ZipFiles, ZipInput, CreateZipOptions, CreateZipAsyncOptions, DeflateRawSync } from "./studio/zip";
export {
  buildBundleZip,
  buildBundleZipAsync,
  validateProject,
  validateBundlePaths,
  projectSize,
  checkBundleSize,
  resolveProjectFile,
  MAX_BUNDLE_COMPRESSED_BYTES,
  MAX_BUNDLE_UNCOMPRESSED_BYTES,
  projectFromFileList,
  projectFromZip,
  projectFromEntries,
  decodeProjectFile,
  isBinaryBmfont,
  BINARY_BMFONT_MESSAGE,
  serializeProject,
  deserializeProject,
  deserializeSession,
  parseStudioLink,
  STUDIO_STORAGE_KEY,
  leaderboardOf,
  withLeaderboard,
} from "./studio/project";
export type { StudioProject, StudioManifest, StudioAchievement, StudioLeaderboard, StudioLink, StudioSession, LocalProject, ProjectEntry } from "./studio/project";
export { readZip, canInflateRaw, MAX_OPEN_ZIP_BYTES } from "./studio/unzip";
export type { ReadZipLimits, ZipEntryData } from "./studio/unzip";
export { PublishDialog } from "./studio/PublishDialog";
export type { PublishDialogProps, PublishMode } from "./studio/PublishDialog";
export { OpenGameDialog } from "./studio/OpenGameDialog";
export type { OpenGameDialogProps } from "./studio/OpenGameDialog";
export { STUDIO_TEMPLATES } from "./studio/templates";
export type { StudioTemplate } from "./studio/templates";
export { StudioPreview, STUDIO_READY_TIMEOUT_MS } from "./studio/StudioPreview";
export type { StudioPreviewProps, StudioConsoleEntry, StudioConsoleLevel } from "./studio/StudioPreview";
export { CodeEditor } from "./studio/CodeEditor";
export type { CodeEditorHandle, CodeEditorProps } from "./studio/CodeEditor";
export type { GamePlayerProps, GamePlayerGame } from "./components/GamePlayer";
export { GameCard, GameCardSkeleton, GameGrid } from "./components/GameCard";
export type { GameCardProps, GameCardHighlight } from "./components/GameCard";
// F060: online multiplayer (parent-side relay and badges)
export {
  NetRelay,
  parseNetClientMessage,
  normalizeRoomCode,
  netRecv,
  netStatusMsg,
  NET_SEND_MAX_BYTES,
  NET_QUEUE_MAX,
  ROOM_CODE_ALPHABET,
} from "./net/NetRelay";
export type { NetStatus, NetUnavailableReason, NetPeer, NetRoomView, NetClientMessage, NetSocket, NetSocketConstructor, NetRelayOptions } from "./net/NetRelay";
export { MultiplayerBadge, multiplayerOf, multiplayerLabel, multiplayerSpoken } from "./components/MultiplayerBadge";
export type { MultiplayerBadgeProps } from "./components/MultiplayerBadge";
export { RelatedGames, RELATED_GAMES_LIMIT } from "./components/RelatedGames";
export { VersionHistory } from "./components/VersionHistory";
export type { VersionHistoryProps } from "./components/VersionHistory";
export { ReleaseNotesField } from "./components/ReleaseNotesField";
export type { ReleaseNotesFieldProps } from "./components/ReleaseNotesField";
export type { RelatedGamesProps } from "./components/RelatedGames";
export { Tabs, TabPanel, ToggleGroup, tabId, tabPanelId } from "./components/Tabs";
export type { TabsProps, TabPanelProps, TabItem, ToggleGroupProps } from "./components/Tabs";
export { StarRating } from "./components/StarRating";
export type { StarRatingProps } from "./components/StarRating";
export { Leaderboard, LEADERBOARD_PERIOD_KEY } from "./components/Leaderboard";
export type { LeaderboardProps } from "./components/Leaderboard";
export {
  LEADERBOARD_PERIODS,
  DEFAULT_LEADERBOARD_CONFIG,
  normalizeLeaderboardConfig,
  toLeaderboardView,
  toScoreResultView,
  sampleLeaderboardView,
  sliceLeaderboardView,
} from "./leaderboard";
export type { LeaderboardView, LeaderboardViewEntry, ScoreResultView } from "./leaderboard";
export { Comments, REPLIES_PER_PAGE } from "./components/Comments";
export type { CommentsProps } from "./components/Comments";
export { CommentItem, CommentBody } from "./components/CommentItem";
export type { CommentItemProps } from "./components/CommentItem";
export { CommentForm, COMMENT_MAX_LENGTH } from "./components/CommentForm";
export type { CommentFormProps } from "./components/CommentForm";
export { CommentSortToggle } from "./components/CommentSortToggle";
export { CommentSettingsForm, COMMENT_MODE_LABELS, SLOW_MODE_LABELS } from "./components/CommentSettingsForm";
export type { CommentSettingsFormProps } from "./components/CommentSettingsForm";
export { CommentSettingsDialog } from "./components/CommentSettingsDialog";
export type { CommentSettingsDialogProps } from "./components/CommentSettingsDialog";
export type { CommentSortToggleProps } from "./components/CommentSortToggle";
export { HeartButton } from "./components/HeartButton";
export type { HeartButtonProps, HeartState } from "./components/HeartButton";
// F007: notifications
export { NotificationBell, NOTIFICATION_PANEL_ID, NOTIFICATION_PANEL_LIMIT } from "./components/NotificationBell";
export { NotificationItem } from "./components/NotificationItem";
export type { NotificationItemProps } from "./components/NotificationItem";
export { NotificationSettingsSection, NOTIFICATION_SETTING_FIELDS } from "./components/NotificationSettings";
export {
  NOTIFICATION_KINDS,
  isKnownNotification,
  notificationParts,
  notificationText,
  osNotificationText,
  safeNotificationPath,
  mergeNotifications,
  unreadBadgeText,
  bellLabel,
  OS_WATERMARK_PREFIX,
  readOsWatermark,
  writeOsWatermark,
  OS_NOTIFICATION_TITLE,
  OS_NOTIFICATION_MAX,
  osNotificationsFor,
  DEFAULT_POLL_SECS,
  POLL_MAX_BACKOFF_SECS,
  POLL_STALE_MS,
  normalizePollSecs,
  notificationPollDelay,
} from "./notifications";
export type { NotificationPart, PollOutcome, PollDelayInput } from "./notifications";
// F018: notification controls
export { muteActionFor } from "./notifications";
export type { MuteAction } from "./notifications";
// F024: screenshot notifications (the NotificationScreenshot type is also covered by `export type *` above)
export { screenshotThumb } from "./notifications";
export type { NotificationScreenshot } from "./api/types";
export {
  tabScope,
  parseTabMessage,
  createTabCoordinator,
  followerWatchdogMs,
  VISIBLE_TTL_MS,
  VISIBLE_PING_MS,
  FOLLOWER_START_GRACE_MS,
} from "./notificationsTabs";
export type {
  TabMessage,
  TabMessageBody,
  TabDeps,
  TabHandlers,
  TabSession,
  TabCoordinator,
  LockManagerLike,
  ChannelLike,
} from "./notificationsTabs";
export { MuteGameButton } from "./components/MuteGameButton";
export type { MuteGameButtonProps } from "./components/MuteGameButton";
export { MuteThreadButton } from "./components/MuteThreadButton";
export type { MuteThreadButtonProps } from "./components/MuteThreadButton";
export { MutedList, MUTES_PER_USER, MUTES_COUNT_FROM } from "./components/MutedList";
export { useSetMute, useMuteToggle, useMuteToasts, muteToastText } from "./components/muteSupport";
export { FileDrop } from "./components/FileDrop";
export type { FileDropProps } from "./components/FileDrop";
export { Layout, Header, Footer, Logo, RequireAuth } from "./components/Layout";
// F048: route-change focus and page announcements
export { useRouteFocusOptOut } from "./components/RouteFocus";
export {
  ROUTE_FOCUS_WAIT_MS,
  ROUTE_ANNOUNCE_DELAY_MS,
  PROFILE_SECTIONS,
  profileShellUser,
  routeChangeKind,
  routeOutletKey,
  pageAnnouncement,
  isEditableElement,
} from "./routeFocus";
// F034: navigation and shared page parts.
export { MenuSheet } from "./components/MenuSheet";
export { PageHeader, Breadcrumbs } from "./components/PageHeader";
export type { Crumb, PageHeaderProps } from "./components/PageHeader";
// Review 17 D8: the shared "On this page" list (Settings) and its jump helper (Docs).
export { OnThisPage, jumpToHeading } from "./components/OnThisPage";
export type { OnThisPageItem } from "./components/OnThisPage";
export { PageError, PageLoading } from "./components/PageStates";
export {
  MAIN_NAV,
  SHEET_GROUPS,
  ACCOUNT_ITEMS,
  visibleItems,
  FOOTER_COLUMNS,
  accountLinkCurrent,
  HELP_TOPIC_IDS,
  isHelpTopicId,
  helpPath,
} from "./nav";
export type { NavItem, HelpTopicId, FooterColumn, FooterLink } from "./nav";
export {
  Alert,
  Avatar,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  FallbackArt,
  LoadError,
  LoadMoreStatus,
  loadMoreHasFocus,
  applyLoadMoreFocus,
  Pagination,
  ProgressBar,
  Skeleton,
  Spinner,
  StarsDisplay,
  TagChip,
  Thumbnail,
  UserLink,
} from "./components/common";
export type { LoadMoreFocus } from "./components/common";
export { useModal } from "./components/useModal";
export type { UseModalOptions } from "./components/useModal";

// F008: collections
export {
  COLLECTION_TITLE_MAX,
  COLLECTION_DESCRIPTION_MAX,
  COLLECTION_DESCRIPTION_LINES_MAX,
  COLLECTION_NOTE_MAX,
  COLLECTIONS_PER_USER_MAX,
  COLLECTION_GAMES_MAX,
  validateCollectionTitle,
  validateCollectionDescription,
  validateCollectionNote,
  normalizeCollectionDescription,
  collectionMessage,
  moveItem,
  collectionPath,
  collectionShareUrl,
  gamesLabel,
} from "./collections";
export {
  isCollectionsUnsupportedError,
  markCollectionsUnsupported,
  noteCollectionsError,
  useCollectionsSupported,
} from "./components/collectionsSupport";
export { CollectionCard, CollectionCardSkeleton, CollectionCover, CollectionGrid, PrivateBadge } from "./components/CollectionCard";
export type { CollectionCardProps, CollectionGridProps } from "./components/CollectionCard";
export { CollectionFormDialog, VISIBILITY_OPTIONS } from "./components/CollectionFormDialog";
export type { CollectionFormDialogProps } from "./components/CollectionFormDialog";
export { AddToCollectionDialog, AddToCollectionButton } from "./components/AddToCollectionDialog";
export type { AddToCollectionDialogProps, AddToCollectionButtonProps } from "./components/AddToCollectionDialog";
export { GameCollections, GAME_COLLECTIONS_LIMIT } from "./components/GameCollections";
export type { GameCollectionsProps } from "./components/GameCollections";
export { CollectionItemRow, collectionItemTitle } from "./components/CollectionItemRow";
export type { CollectionItemRowProps, MoveDirection } from "./components/CollectionItemRow";
export { ProfileCollections, NewCollectionButton, PROFILE_COLLECTIONS_LIMIT } from "./components/ProfileCollections";
export type { ProfileCollectionsProps } from "./components/ProfileCollections";

// F028: public profiles 2
export { appShareUrl, profileShareUrl } from "./share";
export type { ShareConfig } from "./share";
export {
  PROFILE_LINKS_MAX,
  PROFILE_LINK_LABEL_MAX,
  PROFILE_LINK_URL_MAX,
  PROFILE_LINK_URL_MESSAGE,
  PROFILE_OVERVIEW_GAMES,
  PROFILE_GAMES_PER_PAGE,
  PROFILE_SCREENSHOTS_PREVIEW,
  isSafeProfileUrl,
  validateProfileLinkUrl,
  validateProfileLinkLabel,
  trimLinkLabel,
  linkHost,
  profilePath,
  // Review 11 (L1/L2): the shared forbidden-character set and the display name / bio checks.
  isForbiddenLabelCodePoint,
  hasForbiddenProfileChar,
  validateDisplayName,
  validateBio,
  DISPLAY_NAME_CHARS_MESSAGE,
  BIO_CHARS_MESSAGE,
} from "./profile";
export type { ProfileSection } from "./profile";
export { CopyLinkButton } from "./components/CopyLinkButton";
export type { CopyLinkButtonProps } from "./components/CopyLinkButton";

// F056: the item actions menu (More actions on posts, replies and comments).
export { ItemMenu } from "./components/ItemMenu";
export type { ItemMenuEntry, ItemMenuProps } from "./components/ItemMenu";
export { useMenuButton } from "./components/useMenuButton";
export type { MenuButton, MenuButtonOptions } from "./components/useMenuButton";
export { useCopyLink } from "./components/useCopyLink";
export type { CopyLink } from "./components/useCopyLink";
export {
  MORE_ACTIONS_GLYPH,
  moreActionsLabel,
  itemMenuLabel,
  reportItemText,
  reportItemLabel,
  COPY_LINK_TEXT,
  LINK_COPIED_TOAST,
} from "./itemMenu";
export type { ItemMenuKind } from "./itemMenu";
export { ProfileHeader, ProfileHeaderSkeleton, PROFILE_COMPACT_QUERY, profileLinkDisplay } from "./components/ProfileHeader";
export type { ProfileHeaderProps } from "./components/ProfileHeader";
export { ProfileLinksEditor, linkRowErrors, linkLabelErrors, linksForSave, isEmptyLinkRow } from "./components/ProfileLinksEditor";
export type { ProfileLinksEditorProps, ProfileLinksEditorHandle, ProfileLinkRow } from "./components/ProfileLinksEditor";
export { BannerSettings, BANNER_MAX_BYTES } from "./components/BannerSettings";

// F030: user posts (the types come from `export type * from "./api/types"`)
export { postShareUrl } from "./share";
export {
  POST_BODY_MAX,
  POST_LINES_MAX,
  POSTS_PER_PAGE,
  PROFILE_POSTS_PREVIEW,
  POST_LINES_MESSAGE,
  POST_CHARS_MESSAGE,
  normalizePostBody,
  postLength,
  validatePostBody,
  linkifyPost,
  postPath,
  parseAttachParam,
  postComposePath,
  isValidPost,
} from "./posts";
export type { PostSegment, PostAttachRef } from "./posts";
export { PostCard, PostBody, PostCardSkeleton } from "./components/PostCard";
export type { PostCardProps } from "./components/PostCard";
export { PostAttachmentCard } from "./components/PostAttachmentCard";
export { PostComposer, POST_COMPOSER_HINT } from "./components/PostComposer";
export type { PostComposerProps } from "./components/PostComposer";
export { ProfilePosts } from "./components/ProfilePosts";
export type { ProfilePostsProps, ProfilePostsHandle } from "./components/ProfilePosts";
export { PostAboutThisLink } from "./components/PostAboutThis";
export { PostPage } from "./pages/PostPage";
export { ProfilePostsTab } from "./pages/ProfileSections";
export type { PostsLocationState } from "./pages/ProfileSections";

// F038: images in posts, with F039 composer 2 (PostImage, PostImageUpload, CreatePostImageRef come from "./api/types")
export {
  POST_IMAGES_MAX,
  POST_IMAGE_ALT_MAX,
  POST_IMAGE_MAX_BYTES,
  POST_IMAGE_TYPES,
  POST_IMAGES_FULL_MESSAGE,
  POST_IMAGES_FAILED_MESSAGE,
  postImagesOf,
  postImageLabel,
  postImageFallbackAlt,
  singleImageRatio,
  checkPostImageFile,
  normalizeAltText,
  altTextLength,
  validateAltText,
  canSubmitPost,
} from "./posts";
export { POST_DRAFT_KEY_PREFIX, POST_DRAFT_MAX_AGE_DAYS, postDraftKey, readPostDraft, writePostDraft, clearPostDraft } from "./postDraft";
export type { PostDraft } from "./postDraft";
// Review 16, M1: pending upload ids per user (`webgame.posts.pending.{userId}`).
export { POST_PENDING_KEY_PREFIX, postPendingKey, readPendingImages } from "./postPending";
export type { PendingImage } from "./postPending";
export { PostImages, PostImageLightbox, POST_IMAGE_UNAVAILABLE } from "./components/PostImages";
export type { PostImageLightboxProps } from "./components/PostImages";
export { AltTextDialog, ALT_TEXT_HINT, altTextCounter } from "./components/AltTextDialog";
export type { AltTextDialogProps } from "./components/AltTextDialog";
export { AttachDialog, ATTACH_SEARCH_DELAY_MS, ATTACH_SEARCH_BUSY, attachQuery } from "./components/AttachDialog";
export type { AttachDialogProps, Attached } from "./components/AttachDialog";
export { usePostImageUploads, POST_DRAFT_SAVE_DELAY_MS, unavailableImageIndex } from "./components/PostComposer";
export type { PostImageTile, PostImageTileState, PostImageUploads } from "./components/PostComposer";

// F031: post replies and hearts (PostReply, CreatePostReplyRequest, PostHeartResponse come from "./api/types")
export {
  POST_REPLY_CAP,
  REPLY_LINES_MESSAGE,
  postReplyPath,
  repliesLinkText,
  repliesLinkLabel,
  hasPostSocial,
  isValidPostReply,
} from "./posts";
export { PostThread, PostReplyItem, PostReplyForm, POST_REPLY_FORM_ID } from "./components/PostThread";
export type { PostThreadProps, PostReplyItemProps, PostReplyFormProps } from "./components/PostThread";

// Pages
export { HomePage } from "./pages/HomePage";
export { GamePage } from "./pages/GamePage";
export { UploadPage } from "./pages/UploadPage";
export { EditGamePage } from "./pages/EditGamePage";
export { DashboardPage } from "./pages/DashboardPage";
export { ProfilePage, MyProfileRedirect, useProfileOutlet } from "./pages/ProfilePage";
export type { ProfileOutletContext } from "./pages/ProfilePage";
export { ProfileOverview, ProfileGamesTab, ProfileScreenshotsTab } from "./pages/ProfileSections";
export { SettingsPage } from "./pages/SettingsPage";
export { LoginPage, RegisterPage } from "./pages/AuthPages";
export { DocsPage } from "./pages/DocsPage";
export { NotFoundPage } from "./pages/NotFoundPage";
// F037
export { AboutPage } from "./pages/AboutPage";
export { HelpPage, HELP_TOPICS } from "./pages/HelpPage";
export type { HelpTopic, HelpEntry } from "./pages/HelpPage";
export { FavoritesPage } from "./pages/FavoritesPage";
export { GameStatsPage } from "./pages/GameStatsPage";
export { AdminPage } from "./pages/AdminPage";
export { StudioPage, STUDIO_OPEN_FOLDER_EVENT } from "./pages/StudioPage";
export { FeedPage, FEED_TAB_KEY } from "./pages/FeedPage";
export type { FeedTab } from "./pages/FeedPage";
export { FollowListPage } from "./pages/FollowListPage";
// F035: Explore creators
export { CreatorsPage } from "./pages/CreatorsPage";
export { CreatorCard, CreatorCardSkeleton } from "./components/CreatorCard";
export { CREATOR_SORTS, CREATOR_SORT_LABELS, CREATORS_PER_PAGE, parseCreatorSort, creatorsPath, creatorStatsText, isValidCreator } from "./creators";
export type { Creator, CreatorSort, CreatorQuery } from "./api/types";
// F032: home and discover 2 (with F029 featured games)
export { BrowsePage, BROWSE_SORTS } from "./pages/BrowsePage";
export { GameShelf, CreatorSpotlightSection, CollectionsShelf, TagsSection, SEE_ALL_LABEL, SEE_ALL_CREATORS_LABEL } from "./components/HomeSections";
export type { GameShelfProps } from "./components/HomeSections";
export { FeaturedGamesDialog } from "./components/FeaturedGamesDialog";
export type { FeaturedGamesDialogProps } from "./components/FeaturedGamesDialog";
export {
  HOME_SHELF_SIZE,
  HOME_COLLECTIONS_SIZE,
  HOME_TAGS_MAX,
  FEATURED_GAMES_MAX,
  BROWSE_PATH,
  browsePath,
  LEGACY_HOME_KEYS,
  legacyHomeRedirect,
  isValidSpotlight,
  // `moveItem` is already the F008 collections helper (from, to); the F032 one (index, delta) is aliased.
  moveItem as moveItemBy,
} from "./home";
export type { BrowseParams } from "./home";
export type { CreatorSpotlight, ListCollectionsQuery, FeaturedGamesRequest, FeaturedGamesResponse } from "./api/types";
// F033: search (with the F036 tags index)
export { SearchPage } from "./pages/SearchPage";
export { PersonRow, PersonRowSkeleton } from "./components/PersonRow";
export {
  SEARCH_PATH,
  SEARCH_TYPES,
  SEARCH_TYPE_LABELS,
  SEARCH_Q_MAX,
  SEARCH_GAMES_PER_PAGE,
  PEOPLE_PER_PAGE,
  SEARCH_COLLECTIONS_PER_PAGE,
  TAGS_PER_PAGE,
  TAGS_INDEX_PATH,
  parseSearchType,
  parseTagSort,
  parseSearchPage,
  cutCodePoints,
  normalizeSearchQuery,
  searchPath,
  searchCountLabel,
  resultNoun,
  summaryText,
  noResultsTitle,
  personStatsText,
  tagCountText,
  RECENT_SEARCHES_KEY,
  RECENT_SEARCHES_MAX,
  readRecentSearches,
  addRecentSearch,
  removeRecentSearch,
  clearRecentSearches,
  isValidPersonResult,
  isValidTagCount,
  isValidSearchCounts,
} from "./search";
export type { SearchParams } from "./search";
export type { SearchType, SearchCounts, PersonResult, TagSort, SearchQuery, TagSearchQuery } from "./api/types";

// F043: Continue playing and play history; F044: posts about a game or collection
export {
  PLAY_HISTORY_PATH,
  CONTINUE_PLAYING_SIZE,
  PLAY_HISTORY_PER_PAGE,
  PLAY_HISTORY_LINK_LABEL,
  isValidPlayHistoryItem,
  isUpdatedSincePlayed,
  playedText,
  removedText,
} from "./history";
export type { PlayHistoryItem } from "./api/types";
export { ATTACHED_POSTS_PER_PAGE, attachedPostsTitle, attachedPostsEmptyText, ownerBadgeLabel } from "./posts";
export { PlayHistoryPage } from "./pages/PlayHistoryPage";
export { ContinuePlaying } from "./components/ContinuePlaying";
export { AttachedPosts } from "./components/AttachedPosts";
export type { AttachedPostsProps } from "./components/AttachedPosts";
// F036: tag pages; F045: pinned posts (PostCard `pinned`/`pinControl`, ProfilePosts `pinned`/`pinControls`)
export {
  TAG_PAGE_PER_PAGE,
  TAG_COLLECTIONS_PER_PAGE,
  normaliseTag,
  tagPath,
  tagGamesText,
  tagCollectionsTitle,
  isValidTagCollection,
} from "./tags";
export type { TagPathOptions } from "./tags";
export { TagPage } from "./pages/TagPage";
export { TagCollections } from "./components/TagCollections";
export { NotificationsPage, NOTIFICATIONS_PER_PAGE } from "./pages/NotificationsPage";
export { CollectionPage, LINK_COPIED_MS, COLLECTION_CONFLICT_MESSAGE } from "./pages/CollectionPage";
export { UserCollectionsPage, MyCollectionsRedirect, USER_COLLECTIONS_PER_PAGE } from "./pages/UserCollectionsPage";
export { reportActions } from "./pages/AdminPage";
export type { NotificationsFilter } from "./pages/NotificationsPage";
export type { FollowListMode } from "./pages/FollowListPage";

// F042a: block users
export {
  BlocksProvider,
  useBlocks,
  useBlocksStore,
  BlockRevealProvider,
  useBlockedCollapse,
  BlockedItem,
  BlockDialog,
  BlockControls,
  BlockedNotice,
  useProfileBlocked,
  BLOCKED_NOTICE_TITLE_ID,
} from "./components/Block";
export type { BlocksApi, BlockedCollapse, BlockedItemProps, BlockDialogProps, BlockControlsProps, BlockedNoticeProps } from "./components/Block";
export { BlockedUsers, BLOCKED_USERS_SECTION_ID } from "./components/BlockedUsers";
export {
  BLOCKS_MAX,
  BLOCKS_PER_PAGE,
  BLOCKS_COUNT_FROM,
  BLOCKED_SERVER_MESSAGE,
  BLOCK_BUTTON_TEXT,
  UNBLOCK_BUTTON_TEXT,
  blockButtonLabel,
  unblockButtonLabel,
  blockDialogTitle,
  BLOCK_DIALOG_POINTS,
  BLOCK_DIALOG_NOTE,
  BLOCK_DIALOG_CONFIRM,
  BLOCK_DIALOG_CANCEL,
  blockedToast,
  unblockedToast,
  UNBLOCK_ERROR_TITLE,
  blockRateLimitText,
  blockedNoticeTitle,
  BLOCKED_NOTICE_TEXT,
  VIEW_PROFILE_TEXT,
  hiddenItemText,
  showItemLabel,
  showItemAriaLabel,
  FOLLOW_BLOCKED_TEXT,
  BLOCKED_USERS_TITLE,
  BLOCKED_USERS_INTRO,
  BLOCKED_USERS_EMPTY,
  BLOCKED_USERS_ERROR,
  BLOCKED_USERS_LOADING,
  blocksCountText,
  showBlocksCount,
  HELP_BLOCK_HOW,
  HELP_BLOCK_WHAT,
  isValidBlockedUser,
  blockedIdsOf,
} from "./blocks";
export type { BlockedItemKind } from "./blocks";
export type { BlockResponse, BlockedUser, BlockedIds } from "./api/types";

// F040 + F042b: post mutes, reply hearts, Block on content, collapsed collections, follow-list Follow buttons
// (PostReplyHeartResponse, MutedPost, FollowListUser come from "./api/types")
export { BlockActionProvider, useBlockAction, BlockItemButton, blockFocusTarget, ProfileBlockScope, useBlockItemAction } from "./components/Block";
export type { BlockAction, BlockActionItem, BlockItemButtonProps } from "./components/Block";
export { blockActionLabel, blockedItemKey } from "./blocks";
export { MutePostButton, MUTE_POST_TEXT, UNMUTE_POST_TEXT, mutePostLabel } from "./components/MutePostButton";
export type { MutePostButtonProps } from "./components/MutePostButton";
export { MUTED_LIST_ERROR, MUTED_LIST_LOADING, MUTED_LIST_EMPTY } from "./components/MutedList";
export { MUTE_THIS_POST_LABEL } from "./notifications";

// F046: @mentions (MentionSuggestion, MentionSuggestions come from "./api/types")
export {
  MENTIONS_MAX,
  MENTION_SUGGEST_DEBOUNCE_MS,
  MENTION_SUGGEST_LIMIT,
  MENTION_NAME_MIN,
  MENTION_NAME_MAX,
  MENTION_CAP_HINT,
  MENTION_LIST_LABEL,
  MENTION_FOLLOWING_TEXT,
  MENTION_HELP_QUESTION,
  MENTION_HELP_ANSWER,
  mentionsFoundText,
  isMentionNameChar,
  findMentionTokens,
  mentionCandidates,
  distinctMentionCount,
  mentionMap,
  resolvedMentions,
  linkifyMentions,
  mentionPath,
  mentionQueryAt,
  applyMention,
  isValidMentionSuggestion,
} from "./mentions";
export type { MentionToken, ResolvedMention, MentionSegment, MentionQuery } from "./mentions";
export { useMentionAutocomplete } from "./components/MentionAutocomplete";
export type { UseMentionAutocompleteOptions, MentionAutocomplete, MentionTextareaProps } from "./components/MentionAutocomplete";
export type { MentionSuggestion, MentionSuggestions } from "./api/types";

// F053: editing posts and replies (EditPostRequest, EditPostImageRef, EditPostReplyRequest come from "./api/types")
export {
  EDIT_IMAGES_NOTE,
  POST_UPDATED_TOAST,
  REPLY_UPDATED_TOAST,
  EDIT_HELP_QUESTION,
  EDIT_HELP_ANSWER,
  isEdited,
  editedTitle,
  postEditChanged,
  changedAlts,
  latestEdit,
} from "./posts";
export { PostEditForm } from "./components/PostEditForm";
export type { PostEditFormProps } from "./components/PostEditForm";
export { EditedLabel } from "./components/EditedLabel";
export type { EditedLabelProps } from "./components/EditedLabel";

// F055: saved posts (PostSaveResponse, SavedPost, SavedPostsPage come from "./api/types")
export {
  SAVED_POSTS_PATH,
  SAVED_POSTS_PER_PAGE,
  SAVE_POST_TEXT,
  UNSAVE_POST_TEXT,
  savePostLabel,
  POST_SAVED_TOAST,
  POST_UNSAVED_TOAST,
  VIEW_SAVED_POSTS_ACTION,
  SAVE_UNDO_ACTION,
  SAVE_ERROR_TITLE,
  UNSAVE_ERROR_TITLE,
  SAVED_POSTS_TITLE,
  SAVED_POSTS_DESCRIPTION,
  SAVED_POSTS_LOADING,
  SAVED_POSTS_LOAD_MORE_ERROR,
  SAVED_POSTS_UNREADABLE,
  SAVED_POSTS_EMPTY_ICON,
  SAVED_POSTS_EMPTY_TITLE,
  SAVED_POSTS_EMPTY_BODY,
  SAVED_POSTS_EMPTY_ACTION,
  isValidSavedPost,
  SAVED_HELP_QUESTION,
  SAVED_HELP_ANSWER,
} from "./savedPosts";
export { useSaveToggle } from "./components/useSaveToggle";
export type { SaveToggle, SaveToggleOptions } from "./components/useSaveToggle";
export { SavedPostsPage } from "./pages/SavedPostsPage";

// F054: #tags in posts (TagPostsPage, TagSuggestions come from "./api/types"; PostSegment gains `tag`)
export {
  HASHTAGS_MAX,
  HASHTAG_MIN,
  HASHTAG_MAX,
  TAG_SUGGEST_LIMIT,
  TAG_CAP_HINT,
  TAG_LIST_LABEL,
  tagsFoundText,
  tagSuggestionCountText,
  HASHTAG_HELP_QUESTION,
  HASHTAG_HELP_ANSWER,
  isHashtagNameChar,
  findHashtagTokens,
  hashtagCandidates,
  distinctHashtagCount,
  isHashtag,
  hashtagQueryAt,
  applyHashtag,
  isValidTagSuggestion,
} from "./hashtags";
export type { HashtagToken, HashtagQuery } from "./hashtags";
export { TAG_POSTS_PER_PAGE, tagPostsTitle, tagPostsEmptyText } from "./tags";
export { TagPosts, TAG_POSTS_STALLED } from "./components/TagPosts";
export type { TagPostsProps } from "./components/TagPosts";
export type { TagPostsPage, TagSuggestions } from "./api/types";
// F058: post with a tag (`?tag=` on your own Posts section; the tag page's head link)
export { TAG_PARAM, parseTagParam, postWithTagPath, prefillTag } from "./posts";
export { postWithTagLabel, tagPostsEmptyTextSignedIn } from "./tags";
export { asciiLower } from "./hashtags";

// F059: follow tags (TagFollowResponse, FollowedTag, FollowedTagsResponse come from "./api/types")
export { FollowedTagsProvider, useFollowedTags, FollowTagButton } from "./components/FollowTag";
export type { FollowedTagsApi, FollowedTagsStatus, SetTagFollowingOptions } from "./components/FollowTag";
export { FollowedTags } from "./components/FollowedTags";
export { followRateLimitText, isFollowRateLimited } from "./components/Follow";
export {
  FOLLOWED_TAGS_MAX,
  FOLLOWED_TAGS_SECTION_ID,
  FOLLOWED_TAGS_TITLE_ID,
  FOLLOWED_TAGS_TITLE,
  FOLLOWED_TAGS_INTRO,
  FOLLOWED_TAGS_EMPTY,
  FOLLOWED_TAGS_LOADING,
  FOLLOWED_TAGS_ERROR,
  FOLLOWED_TAGS_SEE_ALL,
  FOLLOW_TAG_TEXT,
  FOLLOWING_TAG_TEXT,
  UNFOLLOW_TAG_TEXT,
  followedTagsCountText,
  followTagLabel,
  followingTagToast,
  unfollowedTagToast,
  followTagErrorTitle,
  fromTagText,
  isValidFollowedTag,
  feedItemFromTag,
} from "./followedTags";
export type { TagFollowResponse, FollowedTag, FollowedTagsResponse } from "./api/types";

// F051: share a screenshot as a post (ScreenshotPostImage, ShareScreenshotRequest come from "./api/types")
export {
  SHOT_PICKER_PER_PAGE,
  SCREENSHOT_PARAM,
  SCREENSHOT_ID_MAX,
  parseScreenshotParam,
  postShareScreenshotPath,
  isValidScreenshotPostImage,
  isPickableScreenshot,
  shotPickerRoomText,
  shotPickerAddLabel,
  shotPickerItemLabel,
  FROM_SCREENSHOTS_LABEL,
  SHOT_PICKER_TITLE,
  SHOT_PICKER_LOADING,
  SHOT_PICKER_EMPTY,
  SHOT_PICKER_ERROR,
  SHOT_PICKER_ADDED,
  SHOT_TILE_ADDING,
  SHARE_AS_POST_LABEL,
  SCREENSHOT_SHARE_HELP_QUESTION,
  SCREENSHOT_SHARE_HELP_ANSWER,
} from "./screenshotShare";
export { ScreenshotPickerDialog } from "./components/ScreenshotPickerDialog";
export type { ScreenshotPickerDialogProps, PickedScreenshot } from "./components/ScreenshotPickerDialog";
export type { PostImageTileSource } from "./components/PostComposer";
export type { ScreenshotPostImage, ShareScreenshotRequest } from "./api/types";

// F047: curated home picks (HomeFeatured*, HomePick, AdminHomePicks, HomePicksRequest come from "./api/types")
export {
  HOME_PICKS_MAX,
  HOME_PICKS_PATH,
  isValidHomeFeaturedItem,
  isValidHomePick,
  homePicksOf,
  featuredBadge,
  STAFF_PICK_LABEL,
  TOP_RATED_HERO_LABEL,
  HOME_PICKS_TITLE,
  HOME_PICKS_DESCRIPTION,
  HOME_PICKS_LIST_TITLE,
  HOME_PICKS_EMPTY,
  HOME_PICKS_ADD_TITLE,
  HOME_PICKS_SEARCH_LABEL,
  HOME_PICKS_FULL_TEXT,
  HOME_PICK_HIDDEN_BADGE,
  HOME_PICKS_SAVE_ERROR,
  HOME_PICKS_ADMINS_ONLY,
  homePicksCountText,
  homePickedText,
  homePicksMoveUpLabel,
  homePicksMoveDownLabel,
  homePicksRemoveLabel,
  homePicksAddLabel,
  homePicksAddedLabel,
  homePicksMovedText,
  homePicksRemovedText,
  homePicksAddedText,
  HOME_PICK_PANEL_TITLE,
  FEATURE_ON_HOME_LABEL,
  REMOVE_FROM_HOME_LABEL,
  HOME_PICKS_FULL_PANEL,
  MANAGE_HOME_PICKS_LABEL,
  FEATURED_ON_HOME_TOAST,
  REMOVED_FROM_HOME_TOAST,
  homePickPlaceText,
} from "./homePicks";
export { HomePicksPage } from "./pages/HomePicksPage";
export { HomePickPanel } from "./components/HomePickPanel";
export type { HomePickPanelProps } from "./components/HomePickPanel";
export { loadHomeFeatured } from "./pages/HomePage";
export type { HomeFeatured, HomeFeaturedItem, HomeFeaturedSource, HomePick, AdminHomePicks, HomePicksRequest } from "./api/types";

// F057: editing comments (EditCommentRequest comes from "./api/types")
export { COMMENT_UPDATED_TOAST } from "./api/comments";
export { CommentEditForm } from "./components/CommentEditForm";
export type { CommentEditFormProps } from "./components/CommentEditForm";

// Utils
export {
  formatCount,
  formatDate,
  formatDateTime,
  formatMonthYear,
  timeAgo,
  errorMessage,
  looksLikeZip,
  formatScore,
  formatTimeUntil,
  UPDATED_BADGE_MS,
  isRecentlyUpdated,
  RELEASE_NOTES_MAX,
  gameVersionsPath,
  SCREENSHOTS_SECTION,
  gameScreenshotsPath,
} from "./util";

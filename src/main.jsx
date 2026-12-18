import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { ThemeProvider } from "./contexts/ThemeContext";
import { AuthProvider } from "./contexts/AuthContext";
import { DbTargetProvider } from "./contexts/DbTargetContext";
import AuthGate from "./components/layout/AuthGate";
import App from "./App";
import { FullPageLoader } from "./components/ui/BrandLoader";
import "./index.css";

// Every page is code split: the login screen no longer pays for the charting
// library or the long campaign and table pages. Chunks are fetched on first
// visit and cached by the browser after that.
const HomePage = lazy(() => import("./pages/HomePage"));
const AlertsPage = lazy(() => import("./pages/AlertsPage"));
const AskPage = lazy(() => import("./pages/AskPage"));
const DashboardPage = lazy(() => import("./pages/DashboardPage"));
const CampaignsOpsPage = lazy(() => import("./pages/CampaignsOpsPage"));
const AutopilotPage = lazy(() => import("./pages/AutopilotPage"));
const PitchesPage = lazy(() => import("./pages/pitch/PitchesPage"));
const PitchCreatorsPage = lazy(() => import("./pages/pitch/PitchCreatorsPage"));
const PitchReviewPage = lazy(() => import("./pages/pitch/PitchReviewPage"));
const PitchPartnersPage = lazy(() => import("./pages/pitch/PitchPartnersPage"));
const PitchSignalsPage = lazy(() => import("./pages/pitch/PitchSignalsPage"));
const PitchBrandsPage = lazy(() => import("./pages/pitch/PitchBrandsPage"));
const PitchDailyPage = lazy(() => import("./pages/pitch/PitchDailyPage"));
const PitchProPage = lazy(() => import("./pages/pitch/PitchProPage"));
const PitchSection = lazy(() => import("./components/pitch/PitchParts.jsx").then(m => ({ default: m.PitchSection })));
const CostsPage = lazy(() => import("./pages/CostsPage"));
const ExternalCallsPage = lazy(() => import("./pages/ExternalCallsPage"));
const CallInboxPage = lazy(() => import("./pages/CallInboxPage"));
const AiCreatorsPage = lazy(() => import("./pages/AiCreatorsPage"));
const ContentPage = lazy(() => import("./pages/ContentPage"));
const EmailPage = lazy(() => import("./pages/EmailPage.jsx"));
const SourcesPage = lazy(() => import("./pages/SourcesPage.jsx"));
const CreatorsGtmPage = lazy(() => import("./pages/CreatorsGtmPage.jsx"));
const CreatorsOutreachPage = lazy(() => import("./pages/CreatorsOutreachPage.jsx"));
const ProspectingRepliesPage = lazy(() => import("./pages/ProspectingRepliesPage.jsx"));
const InstagramDmPage = lazy(() => import("./pages/InstagramDmPage.jsx"));
const OutreachPage = lazy(() => import("./pages/OutreachPage"));
const GtmSection = lazy(() => import("./components/gtm/GtmSection.jsx").then(m => ({ default: m.GtmSection })));
import { BRAND_TABS, CREATOR_TABS } from "./components/gtm/gtmTabs.js";
const GtmAgentsPage = lazy(() => import("./pages/GtmAgentsPage"));
const TablePage = lazy(() => import("./pages/TablePage"));
const TableAnalyticsPage = lazy(() => import("./pages/TableAnalyticsPage"));
const TeamPage = lazy(() => import("./pages/TeamPage"));
const SetupPasswordPage = lazy(() => import("./pages/SetupPasswordPage"));
const AcceptInvitePage = lazy(() => import("./pages/AcceptInvitePage"));
const AiInboxPage = lazy(() => import("./pages/AiInboxPage"));
const AiCampaignDetailPage = lazy(() => import("./pages/AiCampaignDetailPage"));
const UsersPage = lazy(() => import("./pages/UsersPage"));
const TrialsPage = lazy(() => import("./pages/TrialsPage"));
const SwitchesPage = lazy(() => import("./pages/SwitchesPage"));
const StrategicPartnersPage = lazy(() => import("./pages/StrategicPartnersPage"));
const CreatorAcquisitionPage = lazy(() => import("./pages/CreatorAcquisitionPage"));
const BrandMatchingPage = lazy(() => import("./pages/BrandMatchingPage"));
const BrandAcquisitionPage = lazy(() => import("./pages/BrandAcquisitionPage"));
const BrandNewsletterPage = lazy(() => import("./pages/BrandNewsletterPage"));
const HelpBotPage = lazy(() => import("./pages/HelpBotPage"));
const HealthPage = lazy(() => import("./pages/HealthPage"));
const BlogPage = lazy(() => import("./pages/blog/BlogPage"));
const BlogEditorPage = lazy(() => import("./pages/blog/BlogEditorPage"));

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <BrowserRouter>
      <ThemeProvider>
        <DbTargetProvider>
          <AuthProvider>
            <Suspense fallback={<FullPageLoader />}>
              <Routes>
                <Route path="/setup-password" element={<SetupPasswordPage />} />
                <Route path="/accept-invite" element={<AcceptInvitePage />} />
                <Route element={<AuthGate />}>
                  <Route element={<App />}>
                    <Route path="/" element={<HomePage />} />
                    <Route path="/alerts" element={<AlertsPage />} />
                    <Route path="/health" element={<HealthPage />} />
                    <Route path="/ask" element={<AskPage />} />
                    <Route path="/dashboard" element={<DashboardPage />} />
                    <Route path="/ops/campaigns" element={<CampaignsOpsPage />} />
                    <Route path="/ops/calls" element={<ExternalCallsPage />} />
                    <Route path="/ops/calls/add" element={<CallInboxPage />} />
                    <Route path="/ops/autopilot" element={<AutopilotPage />} />
                    <Route element={<PitchSection />}>
                      <Route path="/ops/pitch" element={<PitchesPage />} />
                      <Route path="/ops/pitch/daily" element={<PitchDailyPage />} />
                      <Route path="/ops/pitch/review" element={<PitchReviewPage />} />
                      <Route path="/ops/pitch/partners" element={<PitchPartnersPage />} />
                      <Route path="/ops/pitch/signals" element={<PitchSignalsPage />} />
                      <Route path="/ops/pitch/creators" element={<PitchCreatorsPage />} />
                      <Route path="/ops/pitch/brands" element={<PitchBrandsPage />} />
                      <Route path="/ops/pitch/pro" element={<PitchProPage />} />
                    </Route>
                    {/* The page was "Pitch brands" until it became a tab of Pitch. */}
                    <Route path="/ops/pitch-brands" element={<Navigate to="/ops/pitch/brands" replace />} />
                    <Route path="/ops/costs" element={<CostsPage />} />
                    <Route path="/ops/ai-creators" element={<AiCreatorsPage />} />
                    <Route path="/ops/content" element={<ContentPage />} />
                    <Route path="/gtm/outreach" element={<OutreachPage />} />
                    <Route path="/gtm/partners" element={<StrategicPartnersPage />} />
                    <Route path="/gtm/creator-outreach" element={<CreatorAcquisitionPage />} />
                    <Route path="/gtm/brand-matching" element={<BrandMatchingPage />} />
                    <Route path="/gtm/brand-acquisition" element={<BrandAcquisitionPage />} />
                    <Route path="/gtm/brand-newsletter" element={<BrandNewsletterPage />} />
                    <Route element={<GtmSection tabs={BRAND_TABS} />}>
                      <Route path="/gtm/brands" element={<EmailPage />} />
                      <Route path="/ai/agents" element={<GtmAgentsPage />} />
                      <Route path="/gtm/brands/instagram" element={<InstagramDmPage />} />
                      <Route path="/gtm/brands/sources" element={<SourcesPage />} />
                      <Route path="/gtm/brands/replies"
                             element={<Navigate to="/gtm/brands?view=results" replace />} />
                      <Route path="/ai/inbox" element={<AiInboxPage />} />
                    </Route>
                    <Route element={<GtmSection tabs={CREATOR_TABS} />}>
                      <Route path="/gtm/creators" element={<CreatorsGtmPage />} />
                      <Route path="/gtm/creators/outreach" element={<CreatorsOutreachPage />} />
                      <Route path="/gtm/creators/replies"
                             element={<ProspectingRepliesPage kind="creator" />} />
                    </Route>
                    <Route path="/ai/prospecting" element={<Navigate to="/gtm/brands" replace />} />
                    <Route path="/ai/campaigns/:id" element={<AiCampaignDetailPage />} />
                    <Route path="/users" element={<UsersPage />} />
                    <Route path="/trials" element={<TrialsPage />} />
                    <Route path="/ops/switches" element={<SwitchesPage />} />
                    <Route path="/ops/help-bot" element={<HelpBotPage />} />
                    <Route path="/tables/:table" element={<TablePage />} />
                    <Route path="/tables/:table/analytics" element={<TableAnalyticsPage />} />
                    <Route path="/team" element={<TeamPage />} />
                    <Route path="/blog" element={<BlogPage />} />
                    <Route path="/blog/new" element={<BlogEditorPage />} />
                    <Route path="/blog/:id" element={<BlogEditorPage />} />
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Route>
                </Route>
              </Routes>
            </Suspense>
          </AuthProvider>
        </DbTargetProvider>
      </ThemeProvider>
    </BrowserRouter>
  </StrictMode>
);

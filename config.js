/*
 * EXAM OS — Supabase 設定ファイル
 *
 * Supabase ダッシュボード → Project Settings → API で確認できる値を設定してください。
 *   - SUPABASE_URL      : Project URL（例: https://abcdefghijklmnop.supabase.co）
 *   - SUPABASE_ANON_KEY : anon public キー
 *
 * 注意:
 *   - ここに入れるのは「anon public」キーだけです。
 *   - service_role キー（秘密鍵）は絶対にフロントエンドへ埋め込まないでください。
 *   - このファイルは GitHub Pages でもそのまま公開されます（anon キーは公開前提のキーで、
 *     アクセス制御は Supabase 側の Row Level Security で行います）。
 *
 * 未設定のまま開いた場合は「未設定」と表示され、ログイン画面に設定手順の案内が出ます。
 */
window.EXAM_OS_CONFIG = {
  SUPABASE_URL: 'https://aoeuwaftgfscdplbpuoq.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFvZXV3YWZ0Z2ZzY2RwbGJwdW9xIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM0OTY5NDcsImV4cCI6MjEwOTA3Mjk0N30.T79ffILbz67fzbdzq6w6bCOwTuLAr96ws-bXb7knqM4'
};

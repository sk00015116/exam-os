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
  SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co',
  SUPABASE_ANON_KEY: 'YOUR_SUPABASE_ANON_KEY'
};

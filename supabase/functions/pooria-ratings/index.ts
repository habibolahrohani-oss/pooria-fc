import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);
  try {
    const url = Deno.env.get("SUPABASE_URL");
    const secrets = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
    const pubs = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}");
    if (!url || !secrets.default || !pubs.default) return reply({ error: "Server keys unavailable" }, 503);
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return reply({ error: "ورود لازم است" }, 401);
    const auth = createClient(url, pubs.default, { auth: { persistSession: false } });
    const { data: authData, error: authError } = await auth.auth.getUser(token);
    if (authError || !authData.user) return reply({ error: "نشست معتبر نیست" }, 401);
    const db = createClient(url, secrets.default, { auth: { persistSession: false } });
    const { data: profile, error: profileError } = await db.from("profiles")
      .select("id,full_name,role").eq("id", authData.user.id).maybeSingle();
    if (profileError || !profile) return reply({ error: "پروفایل پیدا نشد" }, 403);
    const isAdmin = profile.role === "admin";
    const body = await req.json();
    const action = String(body.action || "");
    const ownPlayer = async () => {
      const { data, error } = await db.from("players").select("id,profile_id,full_name,is_guest")
        .eq("profile_id", profile.id).eq("is_guest", false).maybeSingle();
      if (error) throw error;
      return data;
    };
    if (action === "list") {
      const { data: matches, error } = await db.from("pooria_matches")
        .select("id,match_date,season,result,winner,referee,report,ratings_closed,created_at")
        .order("match_date", { ascending: false });
      if (error) throw error;
      const ids = (matches || []).map((m: any) => m.id);
      if (!ids.length) return reply({ success: true, matches: [] });
      const [{ data: stats, error: se }, { data: ratings, error: re }] = await Promise.all([
        db.from("pooria_match_player_stats").select("match_id,player_id,goals,assists,yellow_cards,red_cards,players(id,profile_id,full_name,is_guest)").in("match_id", ids),
        db.from("pooria_match_ratings").select("match_id,voter_profile_id,target_player_id,rating,players!pooria_match_ratings_target_player_id_fkey(id,profile_id,full_name,is_guest)").in("match_id", ids),
      ]);
      if (se) throw se; if (re) throw re;
      const safeStats = (stats || []).filter((s: any) => s.players && !s.players.is_guest);
      const safeRatings = (ratings || []).filter((r: any) => r.players && !r.players.is_guest);
      if (isAdmin) return reply({ success: true, matches, stats: safeStats, ratings: safeRatings });
      const player = await ownPlayer();
      if (!player) return reply({ success: true, matches: [], stats: [], ratings: [] });
      const participantMatchIds = new Set(safeStats.filter((s: any) => s.player_id === player.id).map((s: any) => s.match_id));
      const mineStats = safeStats.filter((s: any) => s.player_id === player.id);
      const myRatings = safeRatings.filter((r: any) => r.voter_profile_id === profile.id);
      const myReceived = safeRatings.filter((r: any) => r.players?.profile_id === profile.id);
      return reply({
        success: true,
        matches: (matches || []).filter((m: any) => participantMatchIds.has(m.id)),
        stats: mineStats,
        ratings: myRatings,
        received: myReceived.map((r: any) => ({ match_id: r.match_id, rating: r.rating })),
        eligible: safeStats.filter((s: any) => participantMatchIds.has(s.match_id)).map((s: any) => ({
          match_id: s.match_id, player_id: s.player_id, profile_id: s.players.profile_id, name: s.players.full_name,
        })),
      });
    }
    if (action === "create_match") {
      if (!isAdmin) return reply({ error: "فقط مدیر مجاز است" }, 403);
      const date = String(body.match_date || "");
      const result = String(body.result || "");
      const winner = String(body.winner || "draw");
      const attendeeIds = Array.isArray(body.attendee_profile_ids) ? [...new Set(body.attendee_profile_ids.map(String))] : [];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !["black", "white", "draw"].includes(winner) || attendeeIds.length < 2)
        return reply({ error: "اطلاعات مسابقه یا فهرست حاضرین معتبر نیست" }, 400);
      const { data: players, error: pe } = await db.from("players")
        .select("id,profile_id,full_name,is_guest").in("profile_id", attendeeIds).eq("is_guest", false);
      if (pe) throw pe;
      if (!players || players.length !== attendeeIds.length) return reply({ error: "همه حاضرین باید بازیکن اصلی و معتبر باشند؛ مهمان در رأی‌دهی شرکت نمی‌کند" }, 400);
      const { data: match, error: me } = await db.from("pooria_matches").insert({
        match_date: date, season: String(body.season || "فصل جاری"), result,
        winner, referee: String(body.referee || ""), report: String(body.report || ""),
        created_by: profile.id,
      }).select("*").single();
      if (me) throw me;
      const rows = players.map((p: any) => ({ match_id: match.id, player_id: p.id }));
      const { error: ie } = await db.from("pooria_match_player_stats").insert(rows);
      if (ie) { await db.from("pooria_matches").delete().eq("id", match.id); throw ie; }
      return reply({ success: true, match });
    }
    if (action === "save_rating") {
      if (profile.role !== "player") return reply({ error: "فقط بازیکنان مجازند" }, 403);
      const voter = await ownPlayer();
      if (!voter) return reply({ error: "حساب بازیکن معتبر نیست" }, 403);
      const { data: match, error: me } = await db.from("pooria_matches").select("id,ratings_closed").eq("id", body.match_id).maybeSingle();
      if (me) throw me;
      if (!match || match.ratings_closed) return reply({ error: "امتیازدهی این مسابقه بسته است" }, 409);
      const targetId = String(body.target_player_id || "");
      if (targetId === voter.id) return reply({ error: "به خودتان نمی‌توانید نمره بدهید" }, 400);
      const { data: participants, error: pae } = await db.from("pooria_match_player_stats")
        .select("player_id").eq("match_id", match.id).in("player_id", [voter.id, targetId]);
      if (pae) throw pae;
      if ((participants || []).length !== 2) return reply({ error: "فقط بازیکنان حاضر در همان مسابقه مجازند" }, 403);
      const rating = Number(body.rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) return reply({ error: "نمره باید بین ۱ تا ۵ باشد" }, 400);
      const { error } = await db.from("pooria_match_ratings").upsert({
        match_id: match.id, voter_profile_id: profile.id, target_player_id: targetId, rating, updated_at: new Date().toISOString(),
      }, { onConflict: "match_id,voter_profile_id,target_player_id" });
      if (error) throw error;
      return reply({ success: true });
    }
    if (action === "save_stats") {
      if (!isAdmin) return reply({ error: "فقط مدیر مجاز است" }, 403);
      const rows = Array.isArray(body.stats) ? body.stats : [];
      for (const row of rows) {
        const values = {
          goals: Number(row.goals || 0), assists: Number(row.assists || 0),
          yellow_cards: Number(row.yellow_cards || 0), red_cards: Number(row.red_cards || 0),
        };
        if (Object.values(values).some((n) => !Number.isInteger(n) || n < 0)) return reply({ error: "آمار باید عدد صحیح و غیرمنفی باشد" }, 400);
        const { error } = await db.from("pooria_match_player_stats").update({ ...values, updated_at: new Date().toISOString() })
          .eq("match_id", body.match_id).eq("player_id", row.player_id);
        if (error) throw error;
      }
      return reply({ success: true });
    }
    if (action === "close_ratings") {
      if (!isAdmin) return reply({ error: "فقط مدیر مجاز است" }, 403);
      const { error } = await db.from("pooria_matches").update({ ratings_closed: true }).eq("id", body.match_id);
      if (error) throw error;
      return reply({ success: true });
    }
    return reply({ error: "عملیات ناشناخته" }, 400);
  } catch (error) {
    console.error("POORIA ratings error", error);
    return reply({ error: "خطای سرور در پردازش امتیازدهی" }, 500);
  }
});

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-pooria-recovery-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS")
    return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const secretMap = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
  const publishableMap = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}");
  const service = secretMap.default;
  const anon = publishableMap.default;
  if (!url || !service || !anon) {
    return reply({ error: "Server authentication keys are not configured" }, 503);
  }
  const db = createClient(url, service, { auth: { persistSession: false } });

  try {
    const body = await req.json();
    const { action, username, password, full_name, role, phone } = body;
    const name = String(username || "").trim().toLowerCase();

    if (action === "login") {
      if (typeof password !== "string" || password.length === 0 ||
          !/^[a-z0-9][a-z0-9_-]{2,31}$/.test(name)) {
        return reply({ error: "نام کاربری یا رمز اشتباه است" }, 401);
      }
      const { data: profile } = await db.from("profiles")
        .select("id,full_name,role,username")
        .ilike("username", name).maybeSingle();

      if (!profile) return reply({ error: "نام کاربری یا رمز اشتباه است" }, 401);

      const { data: authUser } = await db.auth.admin.getUserById(profile.id);
      if (!authUser?.user?.email)
        return reply({ error: "حساب ورود این کاربر کامل نیست" }, 401);

      const client = createClient(url, anon);
      const { data, error } = await client.auth.signInWithPassword({
        email: authUser.user.email,
        password,
      });
      if (error) return reply({ error: "نام کاربری یا رمز اشتباه است" }, 401);

      return reply({
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        user: profile,
      });
    }

    if (action === "reset_manager_password") {
      // A recovery token is consumed atomically by a database RPC before the password changes.
      const suppliedToken = req.headers.get("x-pooria-recovery-token") || "";
      if (!/^[a-f0-9]{64}$/.test(suppliedToken)) {
        return reply({ error: "درخواست مجاز نیست" }, 401);
      }

      const managerId = "de0ca549-a5ae-4051-9587-764e91d8f1c8";
      if (typeof password !== "string" || password.length < 12 || password.length > 128) {
        return reply({ error: "رمز باید بین ۱۲ تا ۱۲۸ نویسه باشد" }, 400);
      }

      const { data: managerAuth, error: lookupError } = await db.auth.admin.getUserById(managerId);
      if (lookupError || !managerAuth?.user || managerAuth.user.email !== "habibolah.rohani@gmail.com") {
        return reply({ error: "حساب مدیر موردنظر تأیید نشد؛ هیچ تغییری انجام نشد" }, 404);
      }
      const { data: managerProfile, error: profileLookupError } = await db.from("profiles")
        .select("id,role,username").eq("id", managerId).maybeSingle();
      if (profileLookupError || managerProfile?.role !== "admin" || managerProfile?.username !== "admin") {
        return reply({ error: "پروفایل مدیر موردنظر تأیید نشد؛ هیچ تغییری انجام نشد" }, 409);
      }

      const { data: consumed, error: consumeError } = await db.rpc(
        "consume_pooria_manager_recovery_token",
        { p_token: suppliedToken },
      );
      if (consumeError || consumed !== true) {
        console.error("POORIA manager recovery token rejected or already consumed");
        return reply({ error: "مجوز بازیابی نامعتبر، منقضی یا قبلاً استفاده شده است" }, 401);
      }

      const { error: updateError } = await db.auth.admin.updateUserById(managerId, { password });
      if (updateError) {
        console.error("POORIA manager password recovery failed after token consumption");
        return reply({ error: "تغییر رمز انجام نشد؛ مجوز مصرف شده و باید مجوز تازه صادر شود" }, 500);
      }
      return reply({ success: true, message: "رمز مدیر با موفقیت تغییر کرد" });
    }

    if (action === "list_members") {
      const token = req.headers.get("Authorization")?.replace("Bearer ", "");
      if (!token) return reply({ error: "ورود مدیر لازم است" }, 401);
      const client = createClient(url, anon);
      const { data: caller } = await client.auth.getUser(token);
      if (!caller.user) return reply({ error: "نشست معتبر نیست" }, 401);
      const { data: manager } = await db.from("profiles")
        .select("role").eq("id", caller.user.id).maybeSingle();
      if (manager?.role !== "admin") return reply({ error: "فقط مدیر مجاز است" }, 403);
      const { data: profiles, error: profilesError } = await db.from("profiles")
        .select("id,full_name,username,role,phone")
        .in("role", ["player", "referee"])
        .order("full_name", { ascending: true });
      if (profilesError) {
        console.error("POORIA member list failed", profilesError.message);
        return reply({ error: "دریافت فهرست اعضا از پایگاه داده ناموفق بود" }, 500);
      }
      return reply({ success: true, members: profiles || [] });
    }

    if (action === "delete_member") {
      const token = req.headers.get("Authorization")?.replace("Bearer ", "");
      if (!token) return reply({ error: "ورود مدیر لازم است" }, 401);
      const client = createClient(url, anon);
      const { data: caller } = await client.auth.getUser(token);
      if (!caller.user) return reply({ error: "نشست معتبر نیست" }, 401);
      const { data: manager } = await db.from("profiles")
        .select("role").eq("id", caller.user.id).maybeSingle();
      if (manager?.role !== "admin") return reply({ error: "فقط مدیر مجاز است" }, 403);

      const memberId = String(body.user_id || "");
      if (!memberId || memberId === caller.user.id)
        return reply({ error: "شناسه عضو معتبر نیست" }, 400);
      const { data: target, error: targetError } = await db.from("profiles")
        .select("id,role").eq("id", memberId).maybeSingle();
      if (targetError) return reply({ error: "بررسی حساب عضو ناموفق بود" }, 500);
      if (!target || !["player", "referee"].includes(target.role))
        return reply({ error: "عضو موردنظر پیدا نشد" }, 404);

      if (target.role === "player") {
        const { error: playerDeleteError } = await db.from("players")
          .delete().eq("profile_id", memberId);
        if (playerDeleteError) {
          console.error("POORIA player delete failed", playerDeleteError.message);
          return reply({ error: "حذف اطلاعات بازیکن ناموفق بود" }, 500);
        }
      }
      const { error: profileDeleteError } = await db.from("profiles")
        .delete().eq("id", memberId);
      if (profileDeleteError) {
        console.error("POORIA profile delete failed", profileDeleteError.message);
        return reply({ error: "حذف پروفایل عضو ناموفق بود" }, 500);
      }
      const { error: authDeleteError } = await db.auth.admin.deleteUser(memberId);
      if (authDeleteError) {
        console.error("POORIA auth account delete failed", authDeleteError.message);
        return reply({ error: "پروفایل حذف شد، اما حساب ورود حذف نشد؛ نیاز به بررسی دارد" }, 500);
      }
      return reply({ success: true, user_id: memberId });
    }

    if (action === "create_member") {
      const token = req.headers.get("Authorization")?.replace("Bearer ", "");
      if (!token) return reply({ error: "ورود مدیر لازم است" }, 401);

      const client = createClient(url, anon);
      const { data: caller } = await client.auth.getUser(token);
      if (!caller.user) return reply({ error: "نشست معتبر نیست" }, 401);

      const { data: manager } = await db.from("profiles")
        .select("role").eq("id", caller.user.id).maybeSingle();
      if (manager?.role !== "admin")
        return reply({ error: "فقط مدیر مجاز است" }, 403);

      const cleanName = String(full_name || "").trim();
      const cleanPhone = phone == null || String(phone).trim() === ""
        ? null
        : String(phone).trim();

      if (!/^[a-z0-9][a-z0-9_-]{2,31}$/.test(name) ||
          !cleanName || cleanName.length > 200 ||
          (cleanPhone !== null && cleanPhone.length > 64) ||
          typeof password !== "string" || password.length < 12 ||
          !["player", "referee"].includes(role))
        return reply({ error: "اطلاعات حساب معتبر نیست" }, 400);

      const { data: exists } = await db.from("profiles")
        .select("id").ilike("username", name).maybeSingle();
      if (exists) return reply({ error: "این نام کاربری قبلاً ثبت شده" }, 409);

      const email = crypto.randomUUID() + "@accounts.pooriafc.invalid";
      const { data: created, error } = await db.auth.admin.createUser({
        email, password, email_confirm: true,
      });
      if (error || !created.user)
        return reply({ error: error?.message || "ساخت حساب ناموفق بود" }, 400);

      const userId = created.user.id;

      const { error: profileError } = await db.from("profiles").insert({
        id: userId,
        full_name: cleanName,
        username: name,
        role,
        phone: cleanPhone,
      });

      if (profileError) {
        const authCleanup = await db.auth.admin.deleteUser(userId);
        console.error("POORIA profile provisioning failed", {
          authCleanupSucceeded: !authCleanup.error,
        });
        return reply({ error: `ساخت پروفایل ناموفق بود: ${profileError.message}` }, 500);
      }

      if (role === "player") {
        const { error: playerError } = await db.from("players").insert({
          profile_id: userId,
          full_name: cleanName,
          phone: cleanPhone,
          is_guest: false,
        });

        if (playerError) {
          const profileCleanup = await db.from("profiles").delete().eq("id", userId);
          const authCleanup = await db.auth.admin.deleteUser(userId);
          console.error("POORIA player provisioning failed", {
            profileCleanupSucceeded: !profileCleanup.error,
            authCleanupSucceeded: !authCleanup.error,
          });
          return reply({
            error: `ساخت رکورد بازیکن ناموفق بود: ${playerError.message}`,
          }, 500);
        }
      }

      return reply({ success: true, user_id: userId, username: name, role });
    }

    return reply({ error: "عملیات ناشناخته" }, 400);
  } catch (err) {
    console.error("POORIA auth function error", err);
    return reply({ error: err instanceof Error ? err.message : "خطای سرور" }, 500);
  }
});

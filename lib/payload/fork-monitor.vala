namespace Frida {
#if WINDOWS
	public sealed class ForkMonitor : Object {
		public weak ForkHandler handler {
			get;
			construct;
		}

		public ForkMonitor (ForkHandler handler) {
			Object (handler: handler);
		}
	}
#else
	public sealed class ForkMonitor : Object, Gum.InvocationListener {
		public weak ForkHandler handler {
			get;
			construct;
		}

		private State state = IDLE;
		private ChildRecoveryBehavior child_recovery_behavior = NORMAL;
		private string? identifier;

		/* Runs in the forked child, so it must not use GLib or stdio. */
		private static string read_proc (string path) {
			var fd = Posix.open (path, Posix.O_RDONLY);
			if (fd == -1)
				return "";
			var buf = new uint8[4096];
			var n = Posix.read (fd, buf, buf.length - 1);
			Posix.close (fd);
			if (n <= 0)
				return "";
			buf[(int) n] = 0;
			return ((string) buf).strip ();
		}

		private static void * fork_impl;
		private static void * vfork_impl;

		private enum State {
			IDLE,
			FORKING,
		}

		private enum ChildRecoveryBehavior {
			NORMAL,
			DEFERRED_UNTIL_SET_CONTEXT
		}

		private enum HookId {
			FORK,
			SET_CTX
		}

		public ForkMonitor (ForkHandler handler) {
			Object (handler: handler);
		}

		static construct {
			var libc = Gum.Process.get_libc_module ();
			fork_impl = (void *) libc.find_export_by_name ("fork");
			vfork_impl = (void *) libc.find_export_by_name ("vfork");
		}

		construct {
			var interceptor = Gum.Interceptor.obtain ();

			unowned Gum.InvocationListener listener = this;

//#if ANDROID
			if (get_executable_path ().has_prefix ("/system/bin/appspawn")) {
				try {
					string cmdline;
					FileUtils.get_contents ("/proc/self/cmdline", out cmdline);
					/*if (cmdline == "zygote" || cmdline == "zygote64" || cmdline == "usap32" || cmdline == "usap64") {
						var runtime = Gum.Process.find_module_by_name ("libandroid_runtime.so");
						if (runtime != null) {
							var set_argv0 = (void *) runtime.find_export_by_name ("_Z27android_os_Process_setArgV0P7_JNIEnvP8_jobjectP8_jstring");
							if (set_argv0 != null) {
								var set_argv0_options = Gum.AttachOptions ();
								set_argv0_options.listener_function_data = (void *) HookId.SET_ARGV0;
								interceptor.attach (set_argv0, listener, set_argv0_options);
								child_recovery_behavior = DEFERRED_UNTIL_SET_CONTEXT;
							}
						}

						var selinux = Gum.Process.find_module_by_name ("libselinux.so");
						if (selinux != null) {
							var setcontext = (void *) selinux.find_export_by_name ("selinux_android_setcontext");
							if (setcontext != null) {
								var setcontext_options = Gum.AttachOptions ();
								setcontext_options.listener_function_data = (void *) HookId.SET_CTX;
								interceptor.attach (setcontext, listener, setcontext_options);
							}
						}
					}*/
					if (cmdline == "appspawn") {
						var runtime = Gum.Process.find_module_by_name ("libappspawn_common.z.so");
						if (runtime != null) {
							/* appspawn switches the HAP SELinux domain in SpawnSetProperties,
							 * on the fork thread, while the child is still single-threaded.
							 * Recover the agent only after that switch has completed. */
							var set_context = (void *) runtime.find_export_by_name ("SetSelinuxCon");
							if (set_context != null) {
								var set_context_options = Gum.AttachOptions ();
								set_context_options.listener_function_data = (void *) HookId.SET_CTX;
								interceptor.attach (set_context, listener, set_context_options);
								child_recovery_behavior = DEFERRED_UNTIL_SET_CONTEXT;
							}
						}
					}
				} catch (FileError e) {
					/* Not appspawn's runtime layout: leave the default behaviour. */
				}
			}
//#endif

			var fork_options = Gum.AttachOptions ();
			fork_options.listener_function_data = (void *) HookId.FORK;
			interceptor.attach (fork_impl, listener, fork_options);
			interceptor.replace (vfork_impl, fork_impl);
		}

		public override void dispose () {
			var interceptor = Gum.Interceptor.obtain ();

			interceptor.revert (vfork_impl);
			interceptor.detach (this);

			base.dispose ();
		}

		private void on_enter (Gum.InvocationContext context) {
			var hook_id = (HookId) context.get_listener_function_data ();
			switch (hook_id) {
				case FORK:	on_fork_enter (context);	break;
				case SET_CTX:	break;
				default:	assert_not_reached ();
			}
		}

		private void on_leave (Gum.InvocationContext context) {
			var hook_id = (HookId) context.get_listener_function_data ();
			switch (hook_id) {
				case FORK:	on_fork_leave (context);	break;
				case SET_CTX:	on_set_ctx_leave (context);	break;
				default:	assert_not_reached ();
			}
		}

		public void on_fork_enter (Gum.InvocationContext context) {
			state = FORKING;
			identifier = null;
                        //Gum.Arm64CpuContext *ctx = (Gum.Arm64CpuContext *)(context.cpu_context);
                        //uint64 spawncontent = ctx->x[21];
                        //uint32 mode = *(uint32 *)(spawncontent+28);
			handler.prepare_to_fork ();
		}

		public void on_fork_leave (Gum.InvocationContext context) {
			int result = (int) context.get_return_value ();
			if (result != 0) {
				handler.recover_from_fork_in_parent ();
				state = IDLE;
			} else {
				if (child_recovery_behavior == NORMAL) {
					handler.recover_from_fork_in_child (null);
					state = IDLE;
				} else {
					child_recovery_behavior = NORMAL;
				}
			}
		}

		public void on_set_ctx_leave (Gum.InvocationContext context) {
			if (state != FORKING)
				return;

			/* The HAP domain switch has completed on the fork thread while the
			 * child was still single-threaded; only now may the agent start threads. */
			if (identifier == null)
				identifier = read_proc ("/proc/self/cmdline");

			state = IDLE;
			handler.recover_from_fork_in_child (identifier);
		}

		[CCode (has_target = false)]
		private delegate string * GetStringUTFCharsFunc (void * env, void * str_obj, out uint8 is_copy = null);

		[CCode (has_target = false)]
		private delegate string * ReleaseStringUTFCharsFunc (void * env, void * str_obj, string * str_utf8);

		[CCode (has_target = false)]
                private delegate int PrctlFunc (int op, char *name);
	}
#endif

	public interface ForkHandler : Object {
		public abstract void prepare_to_fork ();
		public abstract void recover_from_fork_in_parent ();
		public abstract void recover_from_fork_in_child (string? identifier);

		public abstract void prepare_to_specialize (string identifier);
		public abstract void recover_from_specialization (string identifier);
	}
}

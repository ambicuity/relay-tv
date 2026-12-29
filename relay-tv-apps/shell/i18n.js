// Interface language for the shell-owned UI (first-run overlay, player overlay, player messages).
// The designs stay in their own language; only text the shell draws goes through `t()`.
// - Locale: a saved override (localStorage `relay.locale.v1`) wins, else the first supported entry
//   of navigator.languages (base language: pt-BR -> pt), else English.
// - Strings: one entry per key with every locale side by side; a value is a string or a plural map
//   ({ one, two, few, many, other, zero }) chosen with Intl.PluralRules on `vars.count`.
// - Missing text falls back to English, then to the caller's own default, then to the key.
// - dir(): 'rtl' for Arabic, Hebrew, Persian and Urdu. Media timelines stay LTR (callers decide).
// Exposes window.__relayI18n in the app; Node tests use createI18n().
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayI18n = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var ROOT = typeof globalThis !== 'undefined' ? globalThis : this;
  var STORAGE_KEY = 'relay.locale.v1';
  var DEFAULT_LOCALE = 'en';
  var RTL = Object.freeze(['ar', 'he', 'fa', 'ur']);
  var LANGUAGES = Object.freeze([
    Object.freeze({ code: 'en', name: 'English' }), Object.freeze({ code: 'es', name: 'Español' }),
    Object.freeze({ code: 'fr', name: 'Français' }), Object.freeze({ code: 'de', name: 'Deutsch' }),
    Object.freeze({ code: 'pt', name: 'Português' }), Object.freeze({ code: 'ar', name: 'العربية' }),
    Object.freeze({ code: 'he', name: 'עברית' }),
  ]);
  var SUPPORTED = Object.freeze(LANGUAGES.map(function (l) { return l.code; }));

  // ---- strings ------------------------------------------------------------------------------------
  // Product names (Relay, Relay TV, Xtream Codes, SubSource, OpenSubtitles, AirPlay) stay as they are.
  var S = {
    // First run: welcome
    'ob.welcome.kicker': { en: 'Welcome', es: 'Bienvenida', fr: 'Bienvenue', de: 'Willkommen', pt: 'Boas-vindas', ar: 'أهلًا بك', he: 'ברוכים הבאים' },
    'ob.welcome.title': { en: 'Welcome to Relay TV', es: 'Te damos la bienvenida a Relay TV', fr: 'Bienvenue dans Relay TV', de: 'Willkommen bei Relay TV', pt: 'Boas-vindas ao Relay TV', ar: 'مرحبًا بك في Relay TV', he: 'ברוכים הבאים ל-Relay TV' },
    'ob.welcome.lead': { en: 'Live TV, series and movies from your own playlists, in one place.', es: 'TV en directo, series y películas de tus propias listas, en un solo lugar.', fr: 'TV en direct, séries et films de vos propres playlists, au même endroit.', de: 'Live-TV, Serien und Filme aus deinen eigenen Playlists – alles an einem Ort.', pt: 'TV ao vivo, séries e filmes das suas próprias playlists, em um só lugar.', ar: 'البث المباشر والمسلسلات والأفلام من قوائم التشغيل الخاصة بك، في مكان واحد.', he: 'שידורים חיים, סדרות וסרטים מרשימות ההשמעה שלך, במקום אחד.' },
    'ob.welcome.f1.title': { en: 'Live TV and TV Guide', es: 'TV en directo y guía de TV', fr: 'TV en direct et guide TV', de: 'Live-TV und TV-Guide', pt: 'TV ao vivo e guia de TV', ar: 'البث المباشر ودليل البرامج', he: 'שידורים חיים ולוח שידורים' },
    'ob.welcome.f1.text': { en: 'Live channels and available provider guide data.', es: 'Canales en directo y la guía que ofrezca tu proveedor.', fr: 'Chaînes en direct et données de guide fournies par votre fournisseur.', de: 'Live-Sender und die Programmdaten deines Anbieters.', pt: 'Canais ao vivo e os dados de guia disponíveis do seu provedor.', ar: 'قنوات مباشرة وبيانات دليل البرامج المتاحة من مزوّدك.', he: 'ערוצים חיים ונתוני לוח השידורים הזמינים מהספק.' },
    'ob.welcome.f2.title': { en: 'Series and Movies', es: 'Series y películas', fr: 'Séries et films', de: 'Serien und Filme', pt: 'Séries e filmes', ar: 'المسلسلات والأفلام', he: 'סדרות וסרטים' },
    'ob.welcome.f2.text': { en: 'Your library, organized and searchable.', es: 'Tu biblioteca, organizada y con búsqueda.', fr: 'Votre bibliothèque, organisée et consultable.', de: 'Deine Mediathek, geordnet und durchsuchbar.', pt: 'Sua biblioteca, organizada e pesquisável.', ar: 'مكتبتك، منظّمة وقابلة للبحث.', he: 'הספרייה שלך, מסודרת וניתנת לחיפוש.' },
    'ob.welcome.f3.title': { en: 'Favorites and Watchlist', es: 'Favoritos y lista de seguimiento', fr: 'Favoris et liste de lecture', de: 'Favoriten und Merkliste', pt: 'Favoritos e lista para assistir', ar: 'المفضلة وقائمة المشاهدة', he: 'מועדפים ורשימת צפייה' },
    'ob.welcome.f3.text': { en: 'Keep your channels and titles close at hand.', es: 'Ten tus canales y títulos siempre a mano.', fr: 'Gardez vos chaînes et vos titres à portée de main.', de: 'Deine Sender und Titel immer griffbereit.', pt: 'Mantenha seus canais e títulos sempre à mão.', ar: 'احتفظ بقنواتك وعناوينك في متناول يدك.', he: 'הערוצים והתכנים שלך תמיד בהישג יד.' },
    'ob.welcome.primary': { en: 'Get Started', es: 'Empezar', fr: 'Commencer', de: 'Los geht’s', pt: 'Começar', ar: 'ابدأ', he: 'בואו נתחיל' },
    'ob.welcome.footnote': { en: 'Relay is a media player. It does not provide any content; you add the playlists you have the rights to watch.', es: 'Relay es un reproductor multimedia. No ofrece ningún contenido; tú añades las listas que tienes derecho a ver.', fr: 'Relay est un lecteur multimédia. Il ne fournit aucun contenu ; vous ajoutez les playlists que vous avez le droit de regarder.', de: 'Relay ist ein Mediaplayer und stellt keine Inhalte bereit. Du fügst die Playlists hinzu, die du ansehen darfst.', pt: 'O Relay é um reprodutor de mídia. Ele não fornece nenhum conteúdo; você adiciona as playlists que tem direito de assistir.', ar: 'Relay مشغّل وسائط ولا يقدّم أي محتوى؛ أنت من يضيف قوائم التشغيل التي يحق لك مشاهدتها.', he: 'Relay הוא נגן מדיה ואינו מספק תוכן. אתם מוסיפים את רשימות ההשמעה שיש לכם זכות לצפות בהן.' },
    'ob.language': { en: 'Language', es: 'Idioma', fr: 'Langue', de: 'Sprache', pt: 'Idioma', ar: 'اللغة', he: 'שפה' },
    // First run: playlist
    'ob.playlist.kicker': { en: 'Step {step} of {total}', es: 'Paso {step} de {total}', fr: 'Étape {step} sur {total}', de: 'Schritt {step} von {total}', pt: 'Etapa {step} de {total}', ar: 'الخطوة {step} من {total}', he: 'שלב {step} מתוך {total}' },
    'ob.playlist.title': { en: 'Add your first playlist', es: 'Añade tu primera lista', fr: 'Ajoutez votre première playlist', de: 'Füge deine erste Playlist hinzu', pt: 'Adicione sua primeira playlist', ar: 'أضف أول قائمة تشغيل', he: 'הוספת רשימת ההשמעה הראשונה' },
    'ob.playlist.lead': { en: 'Relay works with the playlist your provider gave you.', es: 'Relay funciona con la lista que te dio tu proveedor.', fr: 'Relay fonctionne avec la playlist fournie par votre fournisseur.', de: 'Relay nutzt die Playlist, die du von deinem Anbieter bekommen hast.', pt: 'O Relay funciona com a playlist que seu provedor forneceu.', ar: 'يعمل Relay مع قائمة التشغيل التي حصلت عليها من مزوّدك.', he: 'Relay עובד עם רשימת ההשמעה שקיבלתם מהספק.' },
    'ob.playlist.f1.text': { en: 'Server address, username and password.', es: 'Dirección del servidor, usuario y contraseña.', fr: 'Adresse du serveur, nom d’utilisateur et mot de passe.', de: 'Serveradresse, Benutzername und Passwort.', pt: 'Endereço do servidor, usuário e senha.', ar: 'عنوان الخادم واسم المستخدم وكلمة المرور.', he: 'כתובת שרת, שם משתמש וסיסמה.' },
    'ob.playlist.f2.title': { en: 'Provider get.php URL', es: 'URL get.php del proveedor', fr: 'URL get.php du fournisseur', de: 'get.php-URL des Anbieters', pt: 'URL get.php do provedor', ar: 'رابط get.php من المزوّد', he: 'כתובת get.php של הספק' },
    'ob.playlist.f2.text': { en: 'An Xtream get.php link containing your account details.', es: 'Un enlace get.php de Xtream con los datos de tu cuenta.', fr: 'Un lien get.php Xtream contenant les informations de votre compte.', de: 'Ein Xtream-get.php-Link mit deinen Kontodaten.', pt: 'Um link get.php do Xtream com os dados da sua conta.', ar: 'رابط get.php من Xtream يتضمن بيانات حسابك.', he: 'קישור get.php של Xtream שכולל את פרטי החשבון שלך.' },
    'ob.playlist.f3.title': { en: 'Your own subscription', es: 'Tu propia suscripción', fr: 'Votre propre abonnement', de: 'Dein eigenes Abo', pt: 'Sua própria assinatura', ar: 'اشتراكك الخاص', he: 'המינוי שלך' },
    'ob.playlist.f3.text': { en: 'Use an active provider account you have permission to watch.', es: 'Usa una cuenta activa de un proveedor que tengas permiso para ver.', fr: 'Utilisez un compte actif que vous êtes autorisé à regarder.', de: 'Nutze ein aktives Anbieterkonto, das du ansehen darfst.', pt: 'Use uma conta ativa de provedor que você tem permissão para assistir.', ar: 'استخدم حسابًا نشطًا لدى مزوّد يحق لك المشاهدة منه.', he: 'יש להשתמש בחשבון פעיל אצל ספק שמותר לך לצפות בו.' },
    'ob.playlist.primary': { en: 'Add Playlist', es: 'Añadir lista', fr: 'Ajouter une playlist', de: 'Playlist hinzufügen', pt: 'Adicionar playlist', ar: 'إضافة قائمة تشغيل', he: 'הוספת רשימת השמעה' },
    'ob.playlist.footnote': { en: 'Relay needs at least one playlist. You can add or change playlists later from Add Playlist.', es: 'Relay necesita al menos una lista. Puedes añadir o cambiar listas más adelante desde Añadir lista.', fr: 'Relay a besoin d’au moins une playlist. Vous pourrez en ajouter ou en changer plus tard depuis Ajouter une playlist.', de: 'Relay braucht mindestens eine Playlist. Weitere kannst du später über „Playlist hinzufügen“ ergänzen oder ändern.', pt: 'O Relay precisa de pelo menos uma playlist. Você pode adicionar ou trocar playlists depois em Adicionar playlist.', ar: 'يحتاج Relay إلى قائمة تشغيل واحدة على الأقل. يمكنك إضافة قوائم أو تغييرها لاحقًا من «إضافة قائمة تشغيل».', he: 'Relay צריך לפחות רשימת השמעה אחת. אפשר להוסיף או להחליף רשימות מאוחר יותר דרך „הוספת רשימת השמעה”.' },
    'ob.pair': { en: 'Set up from phone or computer', es: 'Configurar desde el móvil o el ordenador', fr: 'Configurer depuis un téléphone ou un ordinateur', de: 'Mit Handy oder Computer einrichten', pt: 'Configurar pelo celular ou computador', ar: 'الإعداد من الهاتف أو الكمبيوتر', he: 'הגדרה מהטלפון או מהמחשב' },
    // First run: done
    'ob.done.kicker': { en: 'All set', es: 'Todo listo', fr: 'C’est prêt', de: 'Alles bereit', pt: 'Tudo pronto', ar: 'كل شيء جاهز', he: 'הכול מוכן' },
    'ob.done.title': { en: 'You’re ready to watch', es: 'Ya puedes empezar a ver', fr: 'Vous êtes prêt à regarder', de: 'Du kannst loslegen', pt: 'Tudo pronto para assistir', ar: 'أنت جاهز للمشاهدة', he: 'אפשר להתחיל לצפות' },
    'ob.done.lead': { en: 'Your playlist is in. Browse your library and available guide data.', es: 'Tu lista ya está añadida. Explora tu biblioteca y la guía disponible.', fr: 'Votre playlist est ajoutée. Parcourez votre bibliothèque et le guide disponible.', de: 'Deine Playlist ist da. Stöbere in deiner Mediathek und den Programmdaten.', pt: 'Sua playlist foi adicionada. Explore sua biblioteca e o guia disponível.', ar: 'تمت إضافة قائمة التشغيل. تصفّح مكتبتك ودليل البرامج المتاح.', he: 'רשימת ההשמעה נוספה. אפשר לעיין בספרייה ובלוח השידורים הזמין.' },
    'ob.done.f1.title': { en: 'Home', es: 'Inicio', fr: 'Accueil', de: 'Start', pt: 'Início', ar: 'الرئيسية', he: 'בית' },
    'ob.done.f1.text': { en: 'Featured titles from your playlist.', es: 'Títulos destacados de tu lista.', fr: 'Les titres à la une de votre playlist.', de: 'Empfohlene Titel aus deiner Playlist.', pt: 'Títulos em destaque da sua playlist.', ar: 'عناوين مميّزة من قائمة التشغيل.', he: 'תכנים נבחרים מרשימת ההשמעה שלך.' },
    'ob.done.f2.title': { en: 'TV Guide', es: 'Guía de TV', fr: 'Guide TV', de: 'TV-Guide', pt: 'Guia de TV', ar: 'دليل البرامج', he: 'לוח שידורים' },
    'ob.done.f2.text': { en: 'What is on now and next, by category.', es: 'Lo que se emite ahora y después, por categoría.', fr: 'Ce qui passe maintenant et ensuite, par catégorie.', de: 'Was jetzt und danach läuft, nach Kategorie.', pt: 'O que está passando agora e a seguir, por categoria.', ar: 'ما يُعرض الآن وما يليه، حسب الفئة.', he: 'מה משודר עכשיו ובהמשך, לפי קטגוריה.' },
    'ob.done.f3.title': { en: 'Settings', es: 'Ajustes', fr: 'Réglages', de: 'Einstellungen', pt: 'Configurações', ar: 'الإعدادات', he: 'הגדרות' },
    'ob.done.f3.text': { en: 'Playback, appearance, playlists and more.', es: 'Reproducción, apariencia, listas y más.', fr: 'Lecture, apparence, playlists et plus encore.', de: 'Wiedergabe, Darstellung, Playlists und mehr.', pt: 'Reprodução, aparência, playlists e mais.', ar: 'التشغيل والمظهر وقوائم التشغيل والمزيد.', he: 'ניגון, מראה, רשימות השמעה ועוד.' },
    'ob.done.primary': { en: 'Start Watching', es: 'Empezar a ver', fr: 'Commencer à regarder', de: 'Jetzt ansehen', pt: 'Começar a assistir', ar: 'ابدأ المشاهدة', he: 'התחלת צפייה' },

    // Player overlay: buttons and titles
    'p.fsUnavailable': { en: 'Full screen is not available here', es: 'La pantalla completa no está disponible aquí', fr: 'Le plein écran n’est pas disponible ici', de: 'Vollbild ist hier nicht verfügbar', pt: 'A tela cheia não está disponível aqui', ar: 'وضع ملء الشاشة غير متاح هنا', he: 'מסך מלא אינו זמין כאן' },
    'p.loading': { en: 'Loading video', es: 'Cargando vídeo', fr: 'Chargement de la vidéo', de: 'Video wird geladen', pt: 'Carregando vídeo', ar: 'جارٍ تحميل الفيديو', he: 'הסרטון נטען' },
    'p.unlock': { en: 'Unlock', es: 'Desbloquear', fr: 'Déverrouiller', de: 'Entsperren', pt: 'Desbloquear', ar: 'إلغاء القفل', he: 'ביטול נעילה' },
    'p.btn.speed': { en: 'Playback Speed', es: 'Velocidad de reproducción', fr: 'Vitesse de lecture', de: 'Wiedergabegeschwindigkeit', pt: 'Velocidade de reprodução', ar: 'سرعة التشغيل', he: 'מהירות ניגון' },
    'p.btn.aspect': { en: 'Aspect Ratio (A)', es: 'Relación de aspecto (A)', fr: 'Format d’image (A)', de: 'Seitenverhältnis (A)', pt: 'Proporção (A)', ar: 'نسبة العرض إلى الارتفاع (A)', he: 'יחס תצוגה (A)' },
    'p.btn.lock': { en: 'Lock Controls (L)', es: 'Bloquear controles (L)', fr: 'Verrouiller les commandes (L)', de: 'Steuerung sperren (L)', pt: 'Bloquear controles (L)', ar: 'قفل عناصر التحكم (L)', he: 'נעילת פקדים (L)' },
    'p.btn.info': { en: 'Stream Info (I)', es: 'Información de la emisión (I)', fr: 'Infos du flux (I)', de: 'Stream-Infos (I)', pt: 'Informações da transmissão (I)', ar: 'معلومات البث (I)', he: 'פרטי השידור (I)' },
    'p.btn.settings': { en: 'Player Settings', es: 'Ajustes del reproductor', fr: 'Réglages du lecteur', de: 'Player-Einstellungen', pt: 'Configurações do player', ar: 'إعدادات المشغّل', he: 'הגדרות הנגן' },
    'p.btn.fsExitKey': { en: 'Exit Full Screen (F)', es: 'Salir de pantalla completa (F)', fr: 'Quitter le plein écran (F)', de: 'Vollbild beenden (F)', pt: 'Sair da tela cheia (F)', ar: 'الخروج من ملء الشاشة (F)', he: 'יציאה ממסך מלא (F)' },
    'p.btn.fsEnterKey': { en: 'Full Screen (F)', es: 'Pantalla completa (F)', fr: 'Plein écran (F)', de: 'Vollbild (F)', pt: 'Tela cheia (F)', ar: 'ملء الشاشة (F)', he: 'מסך מלא (F)' },
    'p.btn.fsExit': { en: 'Exit Full Screen', es: 'Salir de pantalla completa', fr: 'Quitter le plein écran', de: 'Vollbild beenden', pt: 'Sair da tela cheia', ar: 'الخروج من ملء الشاشة', he: 'יציאה ממסך מלא' },
    'p.btn.sleep': { en: 'Sleep timer: {time} left', es: 'Temporizador: quedan {time}', fr: 'Minuterie de veille : {time} restantes', de: 'Sleep-Timer: noch {time}', pt: 'Timer de desligamento: faltam {time}', ar: 'مؤقّت الإيقاف: متبقٍّ {time}', he: 'טיימר שינה: נותרו {time}' },
    'p.btn.sleepEoe': { en: 'Sleep timer: stops when this title ends', es: 'Temporizador: se detiene al terminar este título', fr: 'Minuterie de veille : arrêt à la fin de ce titre', de: 'Sleep-Timer: stoppt am Ende dieses Titels', pt: 'Timer de desligamento: para quando este título terminar', ar: 'مؤقّت الإيقاف: يتوقف عند انتهاء هذا العنوان', he: 'טיימר שינה: ייעצר בסוף התוכן הזה' },
    // Player overlay: panel
    'p.panel.title': { en: 'Player', es: 'Reproductor', fr: 'Lecteur', de: 'Player', pt: 'Player', ar: 'المشغّل', he: 'נגן' },
    'p.close': { en: 'Close (Esc)', es: 'Cerrar (Esc)', fr: 'Fermer (Échap)', de: 'Schließen (Esc)', pt: 'Fechar (Esc)', ar: 'إغلاق (Esc)', he: 'סגירה (Esc)' },
    'p.tab.speed': { en: 'Speed', es: 'Velocidad', fr: 'Vitesse', de: 'Tempo', pt: 'Velocidade', ar: 'السرعة', he: 'מהירות' },
    'p.tab.aspect': { en: 'Aspect', es: 'Aspecto', fr: 'Format', de: 'Format', pt: 'Proporção', ar: 'الأبعاد', he: 'יחס' },
    'p.tab.subtitles': { en: 'Subtitles', es: 'Subtítulos', fr: 'Sous-titres', de: 'Untertitel', pt: 'Legendas', ar: 'الترجمة', he: 'כתוביות' },
    'p.tab.audio': { en: 'Audio', es: 'Audio', fr: 'Audio', de: 'Audio', pt: 'Áudio', ar: 'الصوت', he: 'שמע' },
    'p.tab.video': { en: 'Video', es: 'Vídeo', fr: 'Vidéo', de: 'Video', pt: 'Vídeo', ar: 'الفيديو', he: 'וידאו' },
    'p.tab.sleep': { en: 'Sleep', es: 'Temporizador', fr: 'Veille', de: 'Sleep', pt: 'Timer', ar: 'المؤقّت', he: 'שינה' },
    'p.tab.info': { en: 'Info', es: 'Info', fr: 'Infos', de: 'Infos', pt: 'Info', ar: 'معلومات', he: 'מידע' },
    'p.tab.keys': { en: 'Keys', es: 'Teclas', fr: 'Touches', de: 'Tasten', pt: 'Teclas', ar: 'المفاتيح', he: 'מקשים' },
    'p.opt.auto': { en: 'Auto', es: 'Auto', fr: 'Auto', de: 'Auto', pt: 'Auto', ar: 'تلقائي', he: 'אוטומטי' },
    'p.opt.on': { en: 'On', es: 'Activado', fr: 'Activé', de: 'An', pt: 'Ligado', ar: 'تشغيل', he: 'פועל' },
    'p.opt.off': { en: 'Off', es: 'Desactivado', fr: 'Désactivé', de: 'Aus', pt: 'Desligado', ar: 'إيقاف', he: 'כבוי' },
    'p.save': { en: 'Save', es: 'Guardar', fr: 'Enregistrer', de: 'Sichern', pt: 'Salvar', ar: 'حفظ', he: 'שמירה' },
    // Speed and aspect
    'p.speed.title': { en: 'Playback speed', es: 'Velocidad de reproducción', fr: 'Vitesse de lecture', de: 'Wiedergabegeschwindigkeit', pt: 'Velocidade de reprodução', ar: 'سرعة التشغيل', he: 'מהירות ניגון' },
    'p.speed.live': { en: 'Live TV always plays at 1×. Speed applies to movies and series.', es: 'La TV en directo siempre se reproduce a 1×. La velocidad se aplica a películas y series.', fr: 'La TV en direct est toujours lue à 1×. La vitesse s’applique aux films et séries.', de: 'Live-TV läuft immer mit 1×. Das Tempo gilt für Filme und Serien.', pt: 'A TV ao vivo sempre é reproduzida em 1×. A velocidade vale para filmes e séries.', ar: 'يُعرض البث المباشر دائمًا بسرعة 1×. تنطبق السرعة على الأفلام والمسلسلات.', he: 'שידור חי תמיד מתנגן במהירות 1×. המהירות חלה על סרטים וסדרות.' },
    'p.speed.toast': { en: 'Speed {rate}×', es: 'Velocidad {rate}×', fr: 'Vitesse {rate}×', de: 'Tempo {rate}×', pt: 'Velocidade {rate}×', ar: 'السرعة {rate}×', he: 'מהירות {rate}×' },
    'p.aspect.title': { en: 'Aspect ratio', es: 'Relación de aspecto', fr: 'Format d’image', de: 'Seitenverhältnis', pt: 'Proporção', ar: 'نسبة العرض إلى الارتفاع', he: 'יחס תצוגה' },
    'p.aspect.fit': { en: 'Fit', es: 'Ajustar', fr: 'Adapter', de: 'Einpassen', pt: 'Ajustar', ar: 'ملاءمة', he: 'התאמה' },
    'p.aspect.fit.hint': { en: 'Whole picture, black bars if needed', es: 'Imagen completa, con franjas negras si hace falta', fr: 'Image entière, bandes noires si nécessaire', de: 'Ganzes Bild, bei Bedarf mit schwarzen Balken', pt: 'Imagem inteira, com faixas pretas se necessário', ar: 'الصورة كاملة، مع أشرطة سوداء عند الحاجة', he: 'התמונה המלאה, עם פסים שחורים לפי הצורך' },
    'p.aspect.fill': { en: 'Fill', es: 'Rellenar', fr: 'Remplir', de: 'Füllen', pt: 'Preencher', ar: 'تعبئة', he: 'מילוי' },
    'p.aspect.fill.hint': { en: 'Crop to fill the screen', es: 'Recortar para llenar la pantalla', fr: 'Rogner pour remplir l’écran', de: 'Zuschneiden, um den Bildschirm zu füllen', pt: 'Cortar para preencher a tela', ar: 'اقتصاص لملء الشاشة', he: 'חיתוך למילוי המסך' },
    'p.aspect.stretch': { en: 'Stretch', es: 'Estirar', fr: 'Étirer', de: 'Strecken', pt: 'Esticar', ar: 'تمديد', he: 'מתיחה' },
    'p.aspect.stretch.hint': { en: 'Ignore the aspect ratio', es: 'Ignorar la relación de aspecto', fr: 'Ignorer le format d’image', de: 'Seitenverhältnis ignorieren', pt: 'Ignorar a proporção', ar: 'تجاهل نسبة العرض إلى الارتفاع', he: 'התעלמות מיחס התצוגה' },
    'p.aspect.16:9.hint': { en: 'Force widescreen', es: 'Forzar panorámico', fr: 'Forcer le format large', de: 'Breitbild erzwingen', pt: 'Forçar widescreen', ar: 'فرض الشاشة العريضة', he: 'כפיית מסך רחב' },
    'p.aspect.4:3.hint': { en: 'Force classic TV', es: 'Forzar formato de TV clásica', fr: 'Forcer le format TV classique', de: 'Klassisches TV-Format erzwingen', pt: 'Forçar formato de TV clássica', ar: 'فرض شاشة التلفاز التقليدية', he: 'כפיית תצוגת טלוויזיה קלאסית' },
    'p.aspect.zoom': { en: 'Zoom', es: 'Zoom', fr: 'Zoom', de: 'Zoom', pt: 'Zoom', ar: 'تكبير', he: 'הגדלה' },
    'p.aspect.zoom.hint': { en: 'Enlarge the picture by a third', es: 'Ampliar la imagen un tercio', fr: 'Agrandir l’image d’un tiers', de: 'Bild um ein Drittel vergrößern', pt: 'Ampliar a imagem em um terço', ar: 'تكبير الصورة بمقدار الثلث', he: 'הגדלת התמונה בשליש' },
    'p.aspectIs': { en: 'Aspect: {aspect}', es: 'Aspecto: {aspect}', fr: 'Format : {aspect}', de: 'Format: {aspect}', pt: 'Proporção: {aspect}', ar: 'الأبعاد: {aspect}', he: 'יחס: {aspect}' },
    // Audio and video
    'p.audio.title': { en: 'Audio track', es: 'Pista de audio', fr: 'Piste audio', de: 'Tonspur', pt: 'Faixa de áudio', ar: 'المسار الصوتي', he: 'רצועת שמע' },
    'p.audio.liveOne': { en: 'This channel exposes one audio track. Live tracks can be switched when the shell’s media engine remuxes the stream.', es: 'Este canal ofrece una sola pista de audio. Las pistas en directo se pueden cambiar cuando el motor multimedia de la app remultiplexa la emisión.', fr: 'Cette chaîne n’expose qu’une piste audio. Les pistes en direct peuvent être changées quand le moteur multimédia de l’app remultiplexe le flux.', de: 'Dieser Sender bietet eine Tonspur. Live-Tonspuren lassen sich wechseln, wenn die Medien-Engine der App den Stream remuxt.', pt: 'Este canal oferece uma única faixa de áudio. Faixas ao vivo podem ser trocadas quando o mecanismo de mídia do app remultiplexa a transmissão.', ar: 'تقدّم هذه القناة مسارًا صوتيًا واحدًا. يمكن تبديل مسارات البث المباشر عندما يعيد محرّك الوسائط في التطبيق تجميع البث.', he: 'הערוץ הזה מציע רצועת שמע אחת. אפשר להחליף רצועות בשידור חי כשמנוע המדיה של האפליקציה מרכיב מחדש את השידור.' },
    'p.audio.vodOne': { en: 'This title exposes one audio track on this device.', es: 'Este título ofrece una sola pista de audio en este dispositivo.', fr: 'Ce titre n’expose qu’une piste audio sur cet appareil.', de: 'Dieser Titel bietet auf diesem Gerät eine Tonspur.', pt: 'Este título oferece uma única faixa de áudio neste dispositivo.', ar: 'يقدّم هذا العنوان مسارًا صوتيًا واحدًا على هذا الجهاز.', he: 'התוכן הזה מציע רצועת שמע אחת במכשיר הזה.' },
    'p.deint.title': { en: 'Deinterlace', es: 'Desentrelazado', fr: 'Désentrelacement', de: 'Deinterlacing', pt: 'Desentrelaçamento', ar: 'إزالة التشابك', he: 'ביטול שזירה' },
    'p.deint.autoHint': { en: 'When the stream reports interlaced video', es: 'Cuando la emisión indica vídeo entrelazado', fr: 'Quand le flux signale une vidéo entrelacée', de: 'Wenn der Stream Zeilensprung meldet', pt: 'Quando a transmissão informa vídeo entrelaçado', ar: 'عندما يشير البث إلى فيديو متشابك', he: 'כשהשידור מדווח על וידאו שזור' },
    'p.deint.toastOff': { en: 'Deinterlacing off', es: 'Desentrelazado desactivado', fr: 'Désentrelacement désactivé', de: 'Deinterlacing aus', pt: 'Desentrelaçamento desligado', ar: 'تم إيقاف إزالة التشابك', he: 'ביטול השזירה כבוי' },
    'p.deint.toastOn': { en: 'Deinterlacing on (re-encoding video)', es: 'Desentrelazado activado (recodificando el vídeo)', fr: 'Désentrelacement activé (vidéo réencodée)', de: 'Deinterlacing an (Video wird neu kodiert)', pt: 'Desentrelaçamento ligado (recodificando o vídeo)', ar: 'تم تشغيل إزالة التشابك (إعادة ترميز الفيديو)', he: 'ביטול השזירה פועל (הווידאו מקודד מחדש)' },
    'p.deint.toastAuto': { en: 'Deinterlacing auto (re-encoding video)', es: 'Desentrelazado automático (recodificando el vídeo)', fr: 'Désentrelacement automatique (vidéo réencodée)', de: 'Deinterlacing automatisch (Video wird neu kodiert)', pt: 'Desentrelaçamento automático (recodificando o vídeo)', ar: 'إزالة التشابك تلقائيًا (إعادة ترميز الفيديو)', he: 'ביטול שזירה אוטומטי (הווידאו מקודד מחדש)' },
    'p.deint.noEngine': { en: 'Deinterlacing needs the desktop media engine (ffmpeg); it is not available in this app.', es: 'El desentrelazado necesita el motor multimedia de escritorio (ffmpeg); no está disponible en esta app.', fr: 'Le désentrelacement nécessite le moteur multimédia de bureau (ffmpeg) ; il n’est pas disponible dans cette app.', de: 'Deinterlacing braucht die Desktop-Medien-Engine (ffmpeg) und ist in dieser App nicht verfügbar.', pt: 'O desentrelaçamento precisa do mecanismo de mídia do desktop (ffmpeg); ele não está disponível neste app.', ar: 'تحتاج إزالة التشابك إلى محرّك وسائط سطح المكتب (ffmpeg)، وهو غير متاح في هذا التطبيق.', he: 'ביטול שזירה דורש את מנוע המדיה של גרסת המחשב (ffmpeg), שאינו זמין באפליקציה הזו.' },
    'p.deint.help': { en: 'Auto uses the probed field order of movies and series; On also applies to Live TV. The picture is re-encoded, which costs CPU.', es: 'Auto usa el orden de campos detectado en películas y series; Activado también se aplica a la TV en directo. La imagen se recodifica, lo que consume CPU.', fr: 'Auto utilise l’ordre des trames détecté pour les films et séries ; Activé s’applique aussi à la TV en direct. L’image est réencodée, ce qui sollicite le processeur.', de: 'Auto nutzt die erkannte Halbbildreihenfolge von Filmen und Serien; An gilt auch für Live-TV. Das Bild wird neu kodiert, was CPU kostet.', pt: 'Auto usa a ordem de campos detectada em filmes e séries; Ligado também vale para a TV ao vivo. A imagem é recodificada, o que consome CPU.', ar: 'يستخدم الوضع التلقائي ترتيب الحقول المكتشف في الأفلام والمسلسلات، ويشمل وضع التشغيل البث المباشر أيضًا. تُعاد ترميز الصورة، ما يستهلك المعالج.', he: 'מצב אוטומטי משתמש בסדר השדות שזוהה בסרטים ובסדרות; מצב פועל חל גם על שידור חי. התמונה מקודדת מחדש, וזה מעמיס על המעבד.' },
    'p.brightness': { en: 'Brightness', es: 'Brillo', fr: 'Luminosité', de: 'Helligkeit', pt: 'Brilho', ar: 'السطوع', he: 'בהירות' },
    'p.brightness.help': { en: 'Or swipe / scroll vertically on the left half of the picture.', es: 'O desliza o desplázate en vertical sobre la mitad izquierda de la imagen.', fr: 'Ou balayez / faites défiler verticalement sur la moitié gauche de l’image.', de: 'Oder wische bzw. scrolle senkrecht auf der linken Bildhälfte.', pt: 'Ou deslize / role na vertical na metade esquerda da imagem.', ar: 'أو اسحب أو مرّر عموديًا على النصف الأيسر من الصورة.', he: 'או להחליק / לגלול אנכית בחצי השמאלי של התמונה.' },
    'p.volume': { en: 'Volume', es: 'Volumen', fr: 'Volume', de: 'Lautstärke', pt: 'Volume', ar: 'مستوى الصوت', he: 'עוצמת קול' },
    'p.volume.help': { en: 'Or swipe / scroll vertically on the right half. iOS keeps the hardware volume in charge.', es: 'O desliza o desplázate en vertical sobre la mitad derecha. En iOS manda el volumen del dispositivo.', fr: 'Ou balayez / faites défiler verticalement sur la moitié droite. Sur iOS, le volume de l’appareil reste prioritaire.', de: 'Oder wische bzw. scrolle senkrecht auf der rechten Hälfte. Unter iOS bestimmt die Geräte-Lautstärke.', pt: 'Ou deslize / role na vertical na metade direita. No iOS, o volume do aparelho é que manda.', ar: 'أو اسحب أو مرّر عموديًا على النصف الأيمن. في iOS يبقى التحكم لمستوى صوت الجهاز.', he: 'או להחליק / לגלול אנכית בחצי הימני. ב-iOS עוצמת הקול של המכשיר היא הקובעת.' },
    'p.muted': { en: 'Muted', es: 'Silenciado', fr: 'Son coupé', de: 'Stumm', pt: 'Sem som', ar: 'كتم الصوت', he: 'מושתק' },
    'p.unmuted': { en: 'Unmuted', es: 'Sonido activado', fr: 'Son rétabli', de: 'Ton an', pt: 'Som ativado', ar: 'إلغاء كتم الصوت', he: 'השתקה בוטלה' },
    // Subtitles
    'p.subs.title': { en: 'Subtitles', es: 'Subtítulos', fr: 'Sous-titres', de: 'Untertitel', pt: 'Legendas', ar: 'الترجمة', he: 'כתוביות' },
    'p.subs.downloadedLang': { en: '{lang} · downloaded', es: '{lang} · descargado', fr: '{lang} · téléchargé', de: '{lang} · heruntergeladen', pt: '{lang} · baixada', ar: '{lang} · تم تنزيلها', he: '{lang} · הורדה' },
    'p.subs.downloaded': { en: 'Downloaded', es: 'Descargado', fr: 'Téléchargé', de: 'Heruntergeladen', pt: 'Baixada', ar: 'تم تنزيلها', he: 'הורדה' },
    'p.subs.size': { en: 'Size', es: 'Tamaño', fr: 'Taille', de: 'Größe', pt: 'Tamanho', ar: 'الحجم', he: 'גודל' },
    'p.subs.pt': { en: '{n} pt', es: '{n} pt', fr: '{n} pt', de: '{n} pt', pt: '{n} pt', ar: '{n} نقطة', he: '{n} נק׳' },
    'p.subs.prefLang': { en: 'Preferred language', es: 'Idioma preferido', fr: 'Langue préférée', de: 'Bevorzugte Sprache', pt: 'Idioma preferido', ar: 'اللغة المفضّلة', he: 'שפה מועדפת' },
    'p.subs.online': { en: 'Online subtitles', es: 'Subtítulos en línea', fr: 'Sous-titres en ligne', de: 'Online-Untertitel', pt: 'Legendas online', ar: 'ترجمات عبر الإنترنت', he: 'כתוביות מקוונות' },
    'p.subs.onlineVodOnly': { en: 'Online subtitles are available for movies and series.', es: 'Los subtítulos en línea están disponibles para películas y series.', fr: 'Les sous-titres en ligne sont disponibles pour les films et séries.', de: 'Online-Untertitel gibt es für Filme und Serien.', pt: 'As legendas online estão disponíveis para filmes e séries.', ar: 'الترجمات عبر الإنترنت متاحة للأفلام والمسلسلات.', he: 'כתוביות מקוונות זמינות לסרטים ולסדרות.' },
    'p.subs.keySaved': { en: '{service} key saved', es: 'Clave de {service} guardada', fr: 'Clé {service} enregistrée', de: '{service}-Schlüssel gesichert', pt: 'Chave do {service} salva', ar: 'تم حفظ مفتاح {service}', he: 'מפתח {service} נשמר' },
    'p.subs.keyRemoved': { en: '{service} key removed', es: 'Clave de {service} eliminada', fr: 'Clé {service} supprimée', de: '{service}-Schlüssel entfernt', pt: 'Chave do {service} removida', ar: 'تمت إزالة مفتاح {service}', he: 'מפתח {service} הוסר' },
    'p.subs.keyBuiltIn': { en: 'Built-in key in use (type a key to replace it)', es: 'Se usa la clave integrada (escribe una clave para sustituirla)', fr: 'Clé intégrée utilisée (saisissez une clé pour la remplacer)', de: 'Integrierter Schlüssel aktiv (zum Ersetzen neuen eingeben)', pt: 'Chave integrada em uso (digite uma chave para substituí-la)', ar: 'المفتاح المدمج قيد الاستخدام (اكتب مفتاحًا لاستبداله)', he: 'נעשה שימוש במפתח המובנה (אפשר להקליד מפתח כדי להחליף)' },
    'p.subs.keyYours': { en: 'Your key is saved (type to replace, Save empty to remove)', es: 'Tu clave está guardada (escribe para sustituirla o guarda vacío para eliminarla)', fr: 'Votre clé est enregistrée (saisissez-en une autre pour la remplacer, enregistrez vide pour la supprimer)', de: 'Dein Schlüssel ist gesichert (zum Ersetzen neu eingeben, leer sichern zum Entfernen)', pt: 'Sua chave está salva (digite para substituir ou salve vazio para remover)', ar: 'مفتاحك محفوظ (اكتب لاستبداله، أو احفظ الحقل فارغًا لإزالته)', he: 'המפתח שלך נשמר (אפשר להקליד כדי להחליף, או לשמור ריק כדי להסיר)' },
    'p.subs.autoSearching': { en: 'Looking for subtitles automatically…', es: 'Buscando subtítulos automáticamente…', fr: 'Recherche automatique de sous-titres…', de: 'Untertitel werden automatisch gesucht …', pt: 'Procurando legendas automaticamente…', ar: 'جارٍ البحث عن الترجمات تلقائيًا…', he: 'מחפש כתוביות באופן אוטומטי…' },
    'p.subs.autoFound': {
      en: { one: '1 subtitle found automatically. Searched {sources}.', other: '{count} subtitles found automatically. Searched {sources}.' },
      es: { one: 'Se encontró 1 subtítulo automáticamente. Fuentes: {sources}.', other: 'Se encontraron {count} subtítulos automáticamente. Fuentes: {sources}.' },
      fr: { one: '1 sous-titre trouvé automatiquement. Sources : {sources}.', other: '{count} sous-titres trouvés automatiquement. Sources : {sources}.' },
      de: { one: '1 Untertitel automatisch gefunden. Durchsucht: {sources}.', other: '{count} Untertitel automatisch gefunden. Durchsucht: {sources}.' },
      pt: { one: '1 legenda encontrada automaticamente. Fontes: {sources}.', other: '{count} legendas encontradas automaticamente. Fontes: {sources}.' },
      ar: { zero: 'لم يُعثر على أي ترجمة تلقائيًا. المصادر: {sources}.', one: 'عُثر على ترجمة واحدة تلقائيًا. المصادر: {sources}.', two: 'عُثر على ترجمتين تلقائيًا. المصادر: {sources}.', few: 'عُثر على {count} ترجمات تلقائيًا. المصادر: {sources}.', many: 'عُثر على {count} ترجمة تلقائيًا. المصادر: {sources}.', other: 'عُثر على {count} ترجمة تلقائيًا. المصادر: {sources}.' },
      he: { one: 'נמצאה כתובית אחת באופן אוטומטי. מקורות: {sources}.', two: 'נמצאו שתי כתוביות באופן אוטומטי. מקורות: {sources}.', other: 'נמצאו {count} כתוביות באופן אוטומטי. מקורות: {sources}.' },
    },
    'p.subs.autoNone': { en: 'No subtitles found automatically for “{query}”.', es: 'No se encontraron subtítulos automáticamente para «{query}».', fr: 'Aucun sous-titre trouvé automatiquement pour « {query} ».', de: 'Keine Untertitel automatisch gefunden für „{query}“.', pt: 'Nenhuma legenda encontrada automaticamente para “{query}”.', ar: 'لم يُعثر تلقائيًا على ترجمات لـ «{query}».', he: 'לא נמצאו כתוביות באופן אוטומטי עבור „{query}”.' },
    'p.subs.auto': { en: 'Automatic subtitles', es: 'Subtítulos automáticos', fr: 'Sous-titres automatiques', de: 'Automatische Untertitel', pt: 'Legendas automáticas', ar: 'الترجمة التلقائية', he: 'כתוביות אוטומטיות' },
    'p.subs.autoHint': { en: 'Loads the best subtitle in your preferred language when a title starts', es: 'Carga el mejor subtítulo en tu idioma preferido al empezar un título', fr: 'Charge le meilleur sous-titre dans votre langue préférée au début d’un titre', de: 'Lädt beim Start eines Titels den besten Untertitel in deiner bevorzugten Sprache', pt: 'Carrega a melhor legenda no seu idioma preferido quando um título começa', ar: 'يحمّل أفضل ترجمة بلغتك المفضّلة عند بدء أي عنوان', he: 'טוען את הכתובית הטובה ביותר בשפה המועדפת כשתוכן מתחיל' },
    'p.subs.searching': { en: 'Searching…', es: 'Buscando…', fr: 'Recherche…', de: 'Suche läuft …', pt: 'Pesquisando…', ar: 'جارٍ البحث…', he: 'מחפש…' },
    'p.subs.search': { en: 'Search {services}', es: 'Buscar en {services}', fr: 'Rechercher sur {services}', de: '{services} durchsuchen', pt: 'Pesquisar no {services}', ar: 'البحث في {services}', he: 'חיפוש ב-{services}' },
    'p.subs.searchAny': { en: 'Search online subtitles', es: 'Buscar subtítulos en línea', fr: 'Rechercher des sous-titres en ligne', de: 'Online-Untertitel suchen', pt: 'Pesquisar legendas online', ar: 'البحث عن ترجمات عبر الإنترنت', he: 'חיפוש כתוביות מקוונות' },
    'p.subs.searchHint': { en: 'By IMDb id, file hash and title', es: 'Por ID de IMDb, hash del archivo y título', fr: 'Par identifiant IMDb, empreinte du fichier et titre', de: 'Nach IMDb-ID, Datei-Hash und Titel', pt: 'Por ID do IMDb, hash do arquivo e título', ar: 'حسب معرّف IMDb وبصمة الملف والعنوان', he: 'לפי מזהה IMDb, גיבוב הקובץ והשם' },
    'p.subs.osSignedIn': { en: 'OpenSubtitles signed in', es: 'Sesión iniciada en OpenSubtitles', fr: 'Connecté à OpenSubtitles', de: 'Bei OpenSubtitles angemeldet', pt: 'Conectado ao OpenSubtitles', ar: 'تم تسجيل الدخول إلى OpenSubtitles', he: 'מחובר ל-OpenSubtitles' },
    'p.subs.needKey': { en: 'Add an API key below first', es: 'Primero añade una clave de API abajo', fr: 'Ajoutez d’abord une clé API ci-dessous', de: 'Füge zuerst unten einen API-Schlüssel hinzu', pt: 'Adicione primeiro uma chave de API abaixo', ar: 'أضف مفتاح API أدناه أولًا', he: 'יש להוסיף קודם מפתח API למטה' },
    'p.subs.exact': { en: 'exact match', es: 'coincidencia exacta', fr: 'correspondance exacte', de: 'exakter Treffer', pt: 'correspondência exata', ar: 'تطابق تام', he: 'התאמה מדויקת' },
    'p.subs.pack': { en: 'season pack', es: 'temporada completa', fr: 'saison complète', de: 'Staffelpaket', pt: 'temporada completa', ar: 'حزمة الموسم', he: 'חבילת עונה' },
    'p.subs.forced': { en: 'forced only', es: 'solo forzados', fr: 'forcés uniquement', de: 'nur erzwungen', pt: 'somente forçadas', ar: 'إجبارية فقط', he: 'מאולצות בלבד' },
    'p.subs.downloads': {
      en: { one: '{count} download', other: '{count} downloads' }, es: { one: '{count} descarga', other: '{count} descargas' },
      fr: { one: '{count} téléchargement', other: '{count} téléchargements' }, de: { one: '{count} Download', other: '{count} Downloads' },
      pt: { one: '{count} download', other: '{count} downloads' },
      ar: { zero: 'لا تنزيلات', one: 'تنزيل واحد', two: 'تنزيلان', few: '{count} تنزيلات', many: '{count} تنزيلًا', other: '{count} تنزيل' },
      he: { one: 'הורדה אחת', two: 'שתי הורדות', other: '{count} הורדות' },
    },
    'p.subs.hi': { en: 'HI', es: 'para sordos', fr: 'malentendants', de: 'für Hörgeschädigte', pt: 'para surdos', ar: 'لضعاف السمع', he: 'לכבדי שמיעה' },
    'p.subs.machine': { en: 'machine', es: 'automática', fr: 'automatique', de: 'maschinell', pt: 'automática', ar: 'آلية', he: 'מכונה' },
    'p.subs.ssPlaceholder': { en: 'SubSource API key (API tab on subsource.net)', es: 'Clave de API de SubSource (pestaña API en subsource.net)', fr: 'Clé API SubSource (onglet API sur subsource.net)', de: 'SubSource-API-Schlüssel (Tab „API“ auf subsource.net)', pt: 'Chave de API do SubSource (aba API em subsource.net)', ar: 'مفتاح API لـ SubSource (تبويب API في subsource.net)', he: 'מפתח API של SubSource (לשונית API ב-subsource.net)' },
    'p.subs.ssHelp': { en: 'A SubSource API key enables subtitles from subsource.net. It is kept in this device’s secure storage.', es: 'Una clave de API de SubSource activa los subtítulos de subsource.net. Se guarda en el almacenamiento seguro de este dispositivo.', fr: 'Une clé API SubSource active les sous-titres de subsource.net. Elle est conservée dans le stockage sécurisé de cet appareil.', de: 'Ein SubSource-API-Schlüssel schaltet Untertitel von subsource.net frei. Er liegt im sicheren Speicher dieses Geräts.', pt: 'Uma chave de API do SubSource libera legendas de subsource.net. Ela fica no armazenamento seguro deste dispositivo.', ar: 'يتيح مفتاح API لـ SubSource الترجمات من subsource.net، ويُحفظ في التخزين الآمن لهذا الجهاز.', he: 'מפתח API של SubSource מאפשר כתוביות מ-subsource.net. הוא נשמר באחסון המאובטח של המכשיר.' },
    'p.subs.osPlaceholder': { en: 'API key (free at opensubtitles.com/consumers)', es: 'Clave de API (gratis en opensubtitles.com/consumers)', fr: 'Clé API (gratuite sur opensubtitles.com/consumers)', de: 'API-Schlüssel (kostenlos unter opensubtitles.com/consumers)', pt: 'Chave de API (grátis em opensubtitles.com/consumers)', ar: 'مفتاح API (مجاني من opensubtitles.com/consumers)', he: 'מפתח API (בחינם ב-opensubtitles.com/consumers)' },
    'p.subs.osAccount': { en: 'OpenSubtitles account', es: 'Cuenta de OpenSubtitles', fr: 'Compte OpenSubtitles', de: 'OpenSubtitles-Konto', pt: 'Conta do OpenSubtitles', ar: 'حساب OpenSubtitles', he: 'חשבון OpenSubtitles' },
    'p.subs.user': { en: 'Username (optional, raises the quota)', es: 'Usuario (opcional, aumenta el cupo)', fr: 'Nom d’utilisateur (facultatif, augmente le quota)', de: 'Benutzername (optional, erhöht das Kontingent)', pt: 'Usuário (opcional, aumenta a cota)', ar: 'اسم المستخدم (اختياري، يرفع الحصة)', he: 'שם משתמש (לא חובה, מגדיל את המכסה)' },
    'p.subs.pass': { en: 'Password', es: 'Contraseña', fr: 'Mot de passe', de: 'Passwort', pt: 'Senha', ar: 'كلمة المرور', he: 'סיסמה' },
    'p.subs.signedIn': { en: 'Signed in', es: 'Sesión iniciada', fr: 'Connecté', de: 'Angemeldet', pt: 'Conectado', ar: 'تم تسجيل الدخول', he: 'מחובר' },
    'p.subs.signIn': { en: 'Sign in', es: 'Iniciar sesión', fr: 'Se connecter', de: 'Anmelden', pt: 'Entrar', ar: 'تسجيل الدخول', he: 'התחברות' },
    'p.subs.signedInToast': { en: 'Signed in to OpenSubtitles', es: 'Sesión iniciada en OpenSubtitles', fr: 'Connecté à OpenSubtitles', de: 'Bei OpenSubtitles angemeldet', pt: 'Conectado ao OpenSubtitles', ar: 'تم تسجيل الدخول إلى OpenSubtitles', he: 'התחברת ל-OpenSubtitles' },
    'p.subs.osHelp': { en: 'An OpenSubtitles API key (free) adds results from opensubtitles.com. It is stored only on this device.', es: 'Una clave de API de OpenSubtitles (gratis) añade resultados de opensubtitles.com. Solo se guarda en este dispositivo.', fr: 'Une clé API OpenSubtitles (gratuite) ajoute les résultats d’opensubtitles.com. Elle n’est stockée que sur cet appareil.', de: 'Ein (kostenloser) OpenSubtitles-API-Schlüssel ergänzt Treffer von opensubtitles.com. Er wird nur auf diesem Gerät gespeichert.', pt: 'Uma chave de API do OpenSubtitles (grátis) adiciona resultados de opensubtitles.com. Ela fica salva só neste dispositivo.', ar: 'يضيف مفتاح API لـ OpenSubtitles (مجاني) نتائج من opensubtitles.com، ولا يُحفظ إلا على هذا الجهاز.', he: 'מפתח API של OpenSubtitles (בחינם) מוסיף תוצאות מ-opensubtitles.com. הוא נשמר רק במכשיר הזה.' },
    'p.subs.searchingOnline': { en: 'Searching online subtitles…', es: 'Buscando subtítulos en línea…', fr: 'Recherche de sous-titres en ligne…', de: 'Online-Untertitel werden gesucht …', pt: 'Pesquisando legendas online…', ar: 'جارٍ البحث عن ترجمات عبر الإنترنت…', he: 'מחפש כתוביות מקוונות…' },
    'p.subs.searched': { en: 'Searched {sources}.', es: 'Fuentes: {sources}.', fr: 'Sources : {sources}.', de: 'Durchsucht: {sources}.', pt: 'Fontes: {sources}.', ar: 'المصادر: {sources}.', he: 'מקורות: {sources}.' },
    'p.subs.found': {
      en: { one: '1 subtitle found. {searched}', other: '{count} subtitles found. {searched}' },
      es: { one: 'Se encontró 1 subtítulo. {searched}', other: 'Se encontraron {count} subtítulos. {searched}' },
      fr: { one: '1 sous-titre trouvé. {searched}', other: '{count} sous-titres trouvés. {searched}' },
      de: { one: '1 Untertitel gefunden. {searched}', other: '{count} Untertitel gefunden. {searched}' },
      pt: { one: '1 legenda encontrada. {searched}', other: '{count} legendas encontradas. {searched}' },
      ar: { zero: 'لم يُعثر على أي ترجمة. {searched}', one: 'عُثر على ترجمة واحدة. {searched}', two: 'عُثر على ترجمتين. {searched}', few: 'عُثر على {count} ترجمات. {searched}', many: 'عُثر على {count} ترجمة. {searched}', other: 'عُثر على {count} ترجمة. {searched}' },
      he: { one: 'נמצאה כתובית אחת. {searched}', two: 'נמצאו שתי כתוביות. {searched}', other: 'נמצאו {count} כתוביות. {searched}' },
    },
    'p.subs.none': { en: 'No subtitles found for “{query}”. {searched}', es: 'No se encontraron subtítulos para «{query}». {searched}', fr: 'Aucun sous-titre trouvé pour « {query} ». {searched}', de: 'Keine Untertitel gefunden für „{query}“. {searched}', pt: 'Nenhuma legenda encontrada para “{query}”. {searched}', ar: 'لم يُعثر على ترجمات لـ «{query}». {searched}', he: 'לא נמצאו כתוביות עבור „{query}”. {searched}' },
    'p.subs.downloading': { en: 'Downloading {name}…', es: 'Descargando {name}…', fr: 'Téléchargement de {name}…', de: '{name} wird geladen …', pt: 'Baixando {name}…', ar: 'جارٍ تنزيل {name}…', he: 'מוריד את {name}…' },
    'p.subs.aSubtitle': { en: 'subtitle', es: 'subtítulo', fr: 'sous-titre', de: 'Untertitel', pt: 'legenda', ar: 'الترجمة', he: 'כתובית' },
    'p.subs.loadedLang': { en: 'Subtitles loaded: {lang}.', es: 'Subtítulos cargados: {lang}.', fr: 'Sous-titres chargés : {lang}.', de: 'Untertitel geladen: {lang}.', pt: 'Legendas carregadas: {lang}.', ar: 'تم تحميل الترجمة: {lang}.', he: 'הכתוביות נטענו: {lang}.' },
    'p.subs.partial': {
      en: { one: 'Only 1 line — this looks like a forced (foreign-parts) track; choose another for full dialogue.', other: 'Only {count} lines — this looks like a forced (foreign-parts) track; choose another for full dialogue.' },
      es: { one: 'Solo 1 línea: parece una pista forzada (solo partes en otro idioma); elige otra para todo el diálogo.', other: 'Solo {count} líneas: parece una pista forzada (solo partes en otro idioma); elige otra para todo el diálogo.' },
      fr: { one: 'Seulement 1 ligne : il s’agit sans doute d’une piste forcée (passages en langue étrangère) ; choisissez-en une autre pour tous les dialogues.', other: 'Seulement {count} lignes : il s’agit sans doute d’une piste forcée (passages en langue étrangère) ; choisissez-en une autre pour tous les dialogues.' },
      de: { one: 'Nur 1 Zeile – vermutlich eine erzwungene Spur (nur fremdsprachige Stellen); wähle für alle Dialoge eine andere.', other: 'Nur {count} Zeilen – vermutlich eine erzwungene Spur (nur fremdsprachige Stellen); wähle für alle Dialoge eine andere.' },
      pt: { one: 'Só 1 linha — parece uma faixa forçada (só trechos em outro idioma); escolha outra para o diálogo completo.', other: 'Só {count} linhas — parece uma faixa forçada (só trechos em outro idioma); escolha outra para o diálogo completo.' },
      ar: { zero: 'لا توجد أسطر — يبدو أنه مسار إجباري (للمقاطع الأجنبية فقط)؛ اختر مسارًا آخر للحوار الكامل.', one: 'سطر واحد فقط — يبدو أنه مسار إجباري (للمقاطع الأجنبية فقط)؛ اختر مسارًا آخر للحوار الكامل.', two: 'سطران فقط — يبدو أنه مسار إجباري (للمقاطع الأجنبية فقط)؛ اختر مسارًا آخر للحوار الكامل.', few: '{count} أسطر فقط — يبدو أنه مسار إجباري (للمقاطع الأجنبية فقط)؛ اختر مسارًا آخر للحوار الكامل.', many: '{count} سطرًا فقط — يبدو أنه مسار إجباري (للمقاطع الأجنبية فقط)؛ اختر مسارًا آخر للحوار الكامل.', other: '{count} سطر فقط — يبدو أنه مسار إجباري (للمقاطع الأجنبية فقط)؛ اختر مسارًا آخر للحوار الكامل.' },
      he: { one: 'שורה אחת בלבד — נראה שזו רצועה מאולצת (קטעים בשפה זרה בלבד); כדאי לבחור אחרת לדיאלוג המלא.', two: 'שתי שורות בלבד — נראה שזו רצועה מאולצת (קטעים בשפה זרה בלבד); כדאי לבחור אחרת לדיאלוג המלא.', other: '{count} שורות בלבד — נראה שזו רצועה מאולצת (קטעים בשפה זרה בלבד); כדאי לבחור אחרת לדיאלוג המלא.' },
    },
    'p.subs.partialToast': { en: 'Partial subtitles loaded', es: 'Subtítulos parciales cargados', fr: 'Sous-titres partiels chargés', de: 'Unvollständige Untertitel geladen', pt: 'Legendas parciais carregadas', ar: 'تم تحميل ترجمة جزئية', he: 'נטענו כתוביות חלקיות' },
    'p.subs.loaded': { en: 'Subtitles loaded', es: 'Subtítulos cargados', fr: 'Sous-titres chargés', de: 'Untertitel geladen', pt: 'Legendas carregadas', ar: 'تم تحميل الترجمة', he: 'הכתוביות נטענו' },
    'p.list.two': { en: '{a} and {b}', es: '{a} y {b}', fr: '{a} et {b}', de: '{a} und {b}', pt: '{a} e {b}', ar: '{a} و{b}', he: '{a} ו-{b}' },
    'p.lang.title': { en: 'App language', es: 'Idioma de la app', fr: 'Langue de l’app', de: 'App-Sprache', pt: 'Idioma do app', ar: 'لغة التطبيق', he: 'שפת האפליקציה' },
    // Stream info
    'p.info.nothing': { en: 'Nothing is playing.', es: 'No se está reproduciendo nada.', fr: 'Aucune lecture en cours.', de: 'Es läuft gerade nichts.', pt: 'Nada está sendo reproduzido.', ar: 'لا يوجد شيء قيد التشغيل.', he: 'שום דבר לא מתנגן.' },
    'p.engine.direct': { en: 'Direct', es: 'Directo', fr: 'Direct', de: 'Direkt', pt: 'Direto', ar: 'مباشر', he: 'ישיר' },
    'p.engine.remux': { en: 'Remux (audio → AAC)', es: 'Remultiplexado (audio → AAC)', fr: 'Remultiplexage (audio → AAC)', de: 'Remux (Audio → AAC)', pt: 'Remultiplexação (áudio → AAC)', ar: 'إعادة تجميع (الصوت ← AAC)', he: 'הרכבה מחדש (שמע ← AAC)' },
    'p.engine.transcode': { en: 'Transcode (ffmpeg)', es: 'Transcodificación (ffmpeg)', fr: 'Transcodage (ffmpeg)', de: 'Transkodierung (ffmpeg)', pt: 'Transcodificação (ffmpeg)', ar: 'تحويل الترميز (ffmpeg)', he: 'המרת קידוד (ffmpeg)' },
    'p.engine.hls': { en: 'Native HLS', es: 'HLS nativo', fr: 'HLS natif', de: 'Natives HLS', pt: 'HLS nativo', ar: 'HLS أصلي', he: 'HLS מובנה' },
    'p.engine.native': { en: 'Native', es: 'Nativo', fr: 'Natif', de: 'Nativ', pt: 'Nativo', ar: 'أصلي', he: 'מובנה' },
    'p.info.title': { en: 'Title', es: 'Título', fr: 'Titre', de: 'Titel', pt: 'Título', ar: 'العنوان', he: 'שם' },
    'p.info.source': { en: 'Source', es: 'Origen', fr: 'Source', de: 'Quelle', pt: 'Origem', ar: 'المصدر', he: 'מקור' },
    'p.info.type': { en: 'Type', es: 'Tipo', fr: 'Type', de: 'Typ', pt: 'Tipo', ar: 'النوع', he: 'סוג' },
    'p.info.liveTv': { en: 'Live TV', es: 'TV en directo', fr: 'TV en direct', de: 'Live-TV', pt: 'TV ao vivo', ar: 'بث مباشر', he: 'שידור חי' },
    'p.info.episode': { en: 'Series episode', es: 'Episodio de serie', fr: 'Épisode de série', de: 'Serienfolge', pt: 'Episódio de série', ar: 'حلقة مسلسل', he: 'פרק בסדרה' },
    'p.info.movie': { en: 'Movie', es: 'Película', fr: 'Film', de: 'Film', pt: 'Filme', ar: 'فيلم', he: 'סרט' },
    'p.info.engine': { en: 'Engine', es: 'Motor', fr: 'Moteur', de: 'Engine', pt: 'Mecanismo', ar: 'المحرّك', he: 'מנוע' },
    'p.info.container': { en: 'Container', es: 'Contenedor', fr: 'Conteneur', de: 'Container', pt: 'Contêiner', ar: 'الحاوية', he: 'מכל' },
    'p.info.video': { en: 'Video', es: 'Vídeo', fr: 'Vidéo', de: 'Video', pt: 'Vídeo', ar: 'الفيديو', he: 'וידאו' },
    'p.info.interlaced': { en: 'interlaced', es: 'entrelazado', fr: 'entrelacé', de: 'Zeilensprung', pt: 'entrelaçado', ar: 'متشابك', he: 'שזור' },
    'p.info.dynamicRange': { en: 'Dynamic range', es: 'Rango dinámico', fr: 'Plage dynamique', de: 'Dynamikumfang', pt: 'Faixa dinâmica', ar: 'النطاق الديناميكي', he: 'טווח דינמי' },
    'p.info.hdrFromTitle': { en: 'from the title name', es: 'según el nombre del título', fr: 'd’après le nom du titre', de: 'laut Titelname', pt: 'pelo nome do título', ar: 'بحسب اسم العنوان', he: 'לפי שם הכותר' },
    'p.info.toneMapped': { en: '{format} · your display is SDR, shown tone-mapped', es: '{format} · tu pantalla es SDR; se muestra con mapeo de tonos', fr: '{format} · votre écran est SDR, affichage avec mappage des tons', de: '{format} · dein Display ist SDR, Wiedergabe mit Tone-Mapping', pt: '{format} · sua tela é SDR; exibido com mapeamento de tons', ar: '{format} · شاشتك SDR، يُعرض بتحويل نغمي', he: '{format} · המסך שלך SDR, מוצג במיפוי גוונים' },
    'p.info.audio': { en: 'Audio', es: 'Audio', fr: 'Audio', de: 'Audio', pt: 'Áudio', ar: 'الصوت', he: 'שמע' },
    'p.info.subtitles': { en: 'Subtitles', es: 'Subtítulos', fr: 'Sous-titres', de: 'Untertitel', pt: 'Legendas', ar: 'الترجمة', he: 'כתוביות' },
    'p.info.available': {
      en: { other: '{count} available' }, es: { one: '{count} disponible', other: '{count} disponibles' }, fr: { one: '{count} disponible', other: '{count} disponibles' },
      de: { other: '{count} verfügbar' }, pt: { one: '{count} disponível', other: '{count} disponíveis' },
      ar: { one: 'واحدة متاحة', two: 'اثنتان متاحتان', few: '{count} متاحة', many: '{count} متاحة', other: '{count} متاحة' },
      he: { one: 'אחת זמינה', other: '{count} זמינות' },
    },
    'p.info.position': { en: 'Position', es: 'Posición', fr: 'Position', de: 'Position', pt: 'Posição', ar: 'الموضع', he: 'מיקום' },
    'p.info.live': { en: 'Live', es: 'En directo', fr: 'En direct', de: 'Live', pt: 'Ao vivo', ar: 'مباشر', he: 'חי' },
    'p.info.buffer': { en: 'Buffer ahead', es: 'Búfer por delante', fr: 'Mémoire tampon', de: 'Puffer voraus', pt: 'Buffer à frente', ar: 'التخزين المؤقت المسبق', he: 'מאגר קדימה' },
    'p.info.seconds': { en: '{n} s', es: '{n} s', fr: '{n} s', de: '{n} s', pt: '{n} s', ar: '{n} ث', he: '{n} שנ׳' },
    'p.info.bitrate': { en: 'Bitrate', es: 'Tasa de bits', fr: 'Débit', de: 'Bitrate', pt: 'Taxa de bits', ar: 'معدّل البت', he: 'קצב סיביות' },
    'p.info.measured': { en: '{n} Mb/s measured', es: '{n} Mb/s medidos', fr: '{n} Mb/s mesurés', de: '{n} Mbit/s gemessen', pt: '{n} Mb/s medidos', ar: '{n} ميغابت/ث مُقاسة', he: '{n} Mb/s נמדד' },
    'p.info.nominal': { en: '{n} Mb/s nominal', es: '{n} Mb/s nominales', fr: '{n} Mb/s nominal', de: '{n} Mbit/s nominell', pt: '{n} Mb/s nominais', ar: '{n} ميغابت/ث اسمية', he: '{n} Mb/s נומינלי' },
    'p.info.dropped': { en: 'Dropped frames', es: 'Fotogramas perdidos', fr: 'Images perdues', de: 'Verlorene Frames', pt: 'Quadros perdidos', ar: 'الإطارات المفقودة', he: 'פריימים שאבדו' },
    'p.info.of': { en: '{a} of {b}', es: '{a} de {b}', fr: '{a} sur {b}', de: '{a} von {b}', pt: '{a} de {b}', ar: '{a} من {b}', he: '{a} מתוך {b}' },
    'p.info.speed': { en: 'Speed', es: 'Velocidad', fr: 'Vitesse', de: 'Tempo', pt: 'Velocidade', ar: 'السرعة', he: 'מהירות' },
    'p.info.aspect': { en: 'Aspect', es: 'Aspecto', fr: 'Format', de: 'Format', pt: 'Proporção', ar: 'الأبعاد', he: 'יחס' },
    'p.info.stream': { en: 'Stream', es: 'Emisión', fr: 'Flux', de: 'Stream', pt: 'Transmissão', ar: 'البث', he: 'שידור' },
    'p.info.heading': { en: 'Stream information', es: 'Información de la emisión', fr: 'Informations du flux', de: 'Stream-Informationen', pt: 'Informações da transmissão', ar: 'معلومات البث', he: 'פרטי השידור' },
    'p.info.actions': { en: 'Actions', es: 'Acciones', fr: 'Actions', de: 'Aktionen', pt: 'Ações', ar: 'الإجراءات', he: 'פעולות' },
    'p.info.copy': { en: 'Copy stream URL', es: 'Copiar URL de la emisión', fr: 'Copier l’URL du flux', de: 'Stream-URL kopieren', pt: 'Copiar URL da transmissão', ar: 'نسخ رابط البث', he: 'העתקת כתובת השידור' },
    'p.info.copyHint': { en: 'Includes your playlist credentials', es: 'Incluye las credenciales de tu lista', fr: 'Contient les identifiants de votre playlist', de: 'Enthält die Zugangsdaten deiner Playlist', pt: 'Inclui as credenciais da sua playlist', ar: 'يتضمن بيانات اعتماد قائمة التشغيل', he: 'כולל את פרטי ההתחברות של רשימת ההשמעה' },
    'p.info.cast': { en: 'AirPlay / Cast', es: 'AirPlay / Cast', fr: 'AirPlay / Cast', de: 'AirPlay / Cast', pt: 'AirPlay / Cast', ar: 'AirPlay / Cast', he: 'AirPlay / Cast' },
    'p.info.castConnected': { en: '{label} · connected', es: '{label} · conectado', fr: '{label} · connecté', de: '{label} · verbunden', pt: '{label} · conectado', ar: '{label} · متصل', he: '{label} · מחובר' },
    'p.info.chooseDevice': { en: 'Choose a device', es: 'Elige un dispositivo', fr: 'Choisissez un appareil', de: 'Gerät auswählen', pt: 'Escolha um dispositivo', ar: 'اختر جهازًا', he: 'בחירת מכשיר' },
    'p.info.noCast': { en: 'Not available on this device', es: 'No disponible en este dispositivo', fr: 'Non disponible sur cet appareil', de: 'Auf diesem Gerät nicht verfügbar', pt: 'Indisponível neste dispositivo', ar: 'غير متاح على هذا الجهاز', he: 'לא זמין במכשיר הזה' },
    'p.info.pip': { en: 'Picture in Picture', es: 'Imagen en imagen', fr: 'Image dans l’image', de: 'Bild-in-Bild', pt: 'Picture-in-Picture', ar: 'صورة داخل صورة', he: 'תמונה בתוך תמונה' },
    // Keyboard
    'p.keys.title': { en: 'Keyboard', es: 'Teclado', fr: 'Clavier', de: 'Tastatur', pt: 'Teclado', ar: 'لوحة المفاتيح', he: 'מקלדת' },
    'p.key.space': { en: 'Space', es: 'Espacio', fr: 'Espace', de: 'Leertaste', pt: 'Espaço', ar: 'مسافة', he: 'רווח' },
    'p.key.scroll': { en: 'Scroll', es: 'Desplazar', fr: 'Défilement', de: 'Scrollen', pt: 'Rolagem', ar: 'التمرير', he: 'גלילה' },
    'p.key.dblclick': { en: 'Double-click', es: 'Doble clic', fr: 'Double-clic', de: 'Doppelklick', pt: 'Clique duplo', ar: 'نقر مزدوج', he: 'לחיצה כפולה' },
    'p.keys.playPause': { en: 'Play / pause', es: 'Reproducir / pausar', fr: 'Lecture / pause', de: 'Wiedergabe / Pause', pt: 'Reproduzir / pausar', ar: 'تشغيل / إيقاف مؤقت', he: 'ניגון / השהיה' },
    'p.keys.skip': { en: 'Skip back / forward', es: 'Retroceder / avanzar', fr: 'Reculer / avancer', de: 'Zurück / vorspulen', pt: 'Voltar / avançar', ar: 'رجوع / تقديم', he: 'דילוג אחורה / קדימה' },
    'p.keys.upDown': { en: 'Volume (movies) · channel (live)', es: 'Volumen (películas) · canal (directo)', fr: 'Volume (films) · chaîne (direct)', de: 'Lautstärke (Filme) · Sender (live)', pt: 'Volume (filmes) · canal (ao vivo)', ar: 'مستوى الصوت (الأفلام) · القناة (المباشر)', he: 'עוצמת קול (סרטים) · ערוץ (חי)' },
    'p.keys.fullScreen': { en: 'Full screen', es: 'Pantalla completa', fr: 'Plein écran', de: 'Vollbild', pt: 'Tela cheia', ar: 'ملء الشاشة', he: 'מסך מלא' },
    'p.keys.mute': { en: 'Mute', es: 'Silenciar', fr: 'Couper le son', de: 'Stumm', pt: 'Silenciar', ar: 'كتم الصوت', he: 'השתקה' },
    'p.keys.lock': { en: 'Lock / unlock controls', es: 'Bloquear / desbloquear controles', fr: 'Verrouiller / déverrouiller les commandes', de: 'Steuerung sperren / entsperren', pt: 'Bloquear / desbloquear controles', ar: 'قفل / إلغاء قفل عناصر التحكم', he: 'נעילה / ביטול נעילת פקדים' },
    'p.keys.info': { en: 'Stream info', es: 'Información de la emisión', fr: 'Infos du flux', de: 'Stream-Infos', pt: 'Informações da transmissão', ar: 'معلومات البث', he: 'פרטי השידור' },
    'p.keys.subtitles': { en: 'Subtitles', es: 'Subtítulos', fr: 'Sous-titres', de: 'Untertitel', pt: 'Legendas', ar: 'الترجمة', he: 'כתוביות' },
    'p.keys.aspect': { en: 'Cycle aspect ratio', es: 'Cambiar relación de aspecto', fr: 'Changer de format d’image', de: 'Seitenverhältnis wechseln', pt: 'Alternar proporção', ar: 'التبديل بين نسب العرض', he: 'מעבר בין יחסי תצוגה' },
    'p.keys.speed': { en: 'Slower / faster', es: 'Más lento / más rápido', fr: 'Plus lent / plus rapide', de: 'Langsamer / schneller', pt: 'Mais devagar / mais rápido', ar: 'أبطأ / أسرع', he: 'לאט יותר / מהר יותר' },
    'p.keys.toggleSubs': { en: 'Toggle subtitles', es: 'Activar o desactivar subtítulos', fr: 'Afficher / masquer les sous-titres', de: 'Untertitel ein / aus', pt: 'Ativar / desativar legendas', ar: 'إظهار / إخفاء الترجمة', he: 'הצגה / הסתרה של כתוביות' },
    'p.keys.channels': { en: 'Channel list', es: 'Lista de canales', fr: 'Liste des chaînes', de: 'Senderliste', pt: 'Lista de canais', ar: 'قائمة القنوات', he: 'רשימת ערוצים' },
    'p.keys.close': { en: 'Close panel / player', es: 'Cerrar panel / reproductor', fr: 'Fermer le panneau / le lecteur', de: 'Bereich / Player schließen', pt: 'Fechar painel / player', ar: 'إغلاق اللوحة / المشغّل', he: 'סגירת חלונית / נגן' },
    'p.keys.scroll': { en: 'Brightness (left) · volume (right)', es: 'Brillo (izquierda) · volumen (derecha)', fr: 'Luminosité (gauche) · volume (droite)', de: 'Helligkeit (links) · Lautstärke (rechts)', pt: 'Brilho (esquerda) · volume (direita)', ar: 'السطوع (يسار) · مستوى الصوت (يمين)', he: 'בהירות (שמאל) · עוצמת קול (ימין)' },
    'p.keys.dblclick': { en: 'Edges skip · centre full screen', es: 'Bordes: saltar · centro: pantalla completa', fr: 'Bords : saut · centre : plein écran', de: 'Ränder: springen · Mitte: Vollbild', pt: 'Bordas: pular · centro: tela cheia', ar: 'الحواف: تخطٍّ · الوسط: ملء الشاشة', he: 'קצוות: דילוג · מרכז: מסך מלא' },
    // Sleep timer
    'p.sleep.title': { en: 'Sleep timer', es: 'Temporizador de apagado', fr: 'Minuterie de veille', de: 'Sleep-Timer', pt: 'Timer de desligamento', ar: 'مؤقّت الإيقاف', he: 'טיימר שינה' },
    'p.sleep.minutes': { en: '{count} min', es: '{count} min', fr: '{count} min', de: '{count} Min.', pt: '{count} min', ar: '{count} د', he: '{count} דק׳' },
    'p.sleep.eoe': { en: 'End of episode', es: 'Fin del episodio', fr: 'Fin de l’épisode', de: 'Ende der Folge', pt: 'Fim do episódio', ar: 'نهاية الحلقة', he: 'סוף הפרק' },
    'p.sleep.stopsIn': { en: 'Playback stops in {time}', es: 'La reproducción se detendrá en {time}', fr: 'La lecture s’arrêtera dans {time}', de: 'Wiedergabe stoppt in {time}', pt: 'A reprodução para em {time}', ar: 'سيتوقف التشغيل بعد {time}', he: 'הניגון ייעצר בעוד {time}' },
    'p.sleep.stopsEoe': { en: 'Playback stops when this title ends', es: 'La reproducción se detendrá al terminar este título', fr: 'La lecture s’arrêtera à la fin de ce titre', de: 'Wiedergabe stoppt am Ende dieses Titels', pt: 'A reprodução para quando este título terminar', ar: 'سيتوقف التشغيل عند انتهاء هذا العنوان', he: 'הניגון ייעצר בסוף התוכן הזה' },
    'p.sleep.inactive': { en: 'Playback keeps going until you stop it.', es: 'La reproducción sigue hasta que la detengas.', fr: 'La lecture continue jusqu’à ce que vous l’arrêtiez.', de: 'Die Wiedergabe läuft, bis du sie stoppst.', pt: 'A reprodução continua até você parar.', ar: 'يستمر التشغيل حتى توقفه بنفسك.', he: 'הניגון ממשיך עד שתעצרו אותו.' },
    'p.sleep.help': { en: 'When the timer ends, playback stops and the provider connection is released.', es: 'Al acabar el temporizador, la reproducción se detiene y se libera la conexión con el proveedor.', fr: 'À la fin de la minuterie, la lecture s’arrête et la connexion au fournisseur est libérée.', de: 'Wenn der Timer abläuft, stoppt die Wiedergabe und die Verbindung zum Anbieter wird freigegeben.', pt: 'Quando o timer acaba, a reprodução para e a conexão com o provedor é liberada.', ar: 'عند انتهاء المؤقّت يتوقف التشغيل ويُحرَّر الاتصال بالمزوّد.', he: 'כשהטיימר מסתיים, הניגון נעצר והחיבור לספק משתחרר.' },
    'p.sleep.eoeLive': { en: 'End of episode is available for movies and series.', es: 'Fin del episodio está disponible para películas y series.', fr: 'Fin de l’épisode est disponible pour les films et séries.', de: '„Ende der Folge“ gibt es für Filme und Serien.', pt: 'Fim do episódio está disponível para filmes e séries.', ar: 'خيار «نهاية الحلقة» متاح للأفلام والمسلسلات.', he: 'האפשרות „סוף הפרק” זמינה לסרטים ולסדרות.' },
    'p.sleep.unavailable': { en: 'The sleep timer is not available in this build.', es: 'El temporizador de apagado no está disponible en esta versión.', fr: 'La minuterie de veille n’est pas disponible dans cette version.', de: 'Der Sleep-Timer ist in dieser Version nicht verfügbar.', pt: 'O timer de desligamento não está disponível nesta versão.', ar: 'مؤقّت الإيقاف غير متاح في هذا الإصدار.', he: 'טיימר השינה אינו זמין בגרסה הזו.' },
    'p.sleep.setToast': { en: 'Sleep timer: {label}', es: 'Temporizador: {label}', fr: 'Minuterie de veille : {label}', de: 'Sleep-Timer: {label}', pt: 'Timer de desligamento: {label}', ar: 'مؤقّت الإيقاف: {label}', he: 'טיימר שינה: {label}' },
    'p.sleep.offToast': { en: 'Sleep timer off', es: 'Temporizador desactivado', fr: 'Minuterie de veille désactivée', de: 'Sleep-Timer aus', pt: 'Timer de desligamento desativado', ar: 'تم إيقاف مؤقّت الإيقاف', he: 'טיימר השינה כובה' },
    'p.sleep.failed': { en: 'Could not set the sleep timer: {error}', es: 'No se pudo programar el temporizador: {error}', fr: 'Impossible de régler la minuterie de veille : {error}', de: 'Sleep-Timer konnte nicht gestellt werden: {error}', pt: 'Não foi possível definir o timer: {error}', ar: 'تعذّر ضبط مؤقّت الإيقاف: {error}', he: 'לא ניתן להגדיר את טיימר השינה: {error}' },

    // Player engine messages (shell/player.js)
    'pl.subN': { en: 'Subtitles {n}', es: 'Subtítulos {n}', fr: 'Sous-titres {n}', de: 'Untertitel {n}', pt: 'Legendas {n}', ar: 'الترجمة {n}', he: 'כתוביות {n}' },
    'pl.audioN': { en: 'Audio {n}', es: 'Audio {n}', fr: 'Audio {n}', de: 'Audio {n}', pt: 'Áudio {n}', ar: 'الصوت {n}', he: 'שמע {n}' },
    'pl.vpnBlocked': { en: 'This stream is blocked: the VPN is off and the kill switch is on. Connect the VPN, or turn the kill switch off in Settings ▸ Network ▸ VPN.', es: 'Esta emisión está bloqueada: la VPN está desconectada y el interruptor de seguridad está activado. Conecta la VPN o desactiva el interruptor en Ajustes ▸ Red ▸ VPN.', fr: 'Ce flux est bloqué : le VPN est désactivé et le kill switch est activé. Connectez le VPN ou désactivez le kill switch dans Réglages ▸ Réseau ▸ VPN.', de: 'Dieser Stream ist gesperrt: Das VPN ist aus und der Kill Switch ist an. Verbinde das VPN oder schalte den Kill Switch unter Einstellungen ▸ Netzwerk ▸ VPN aus.', pt: 'Esta transmissão está bloqueada: a VPN está desligada e o kill switch está ativado. Conecte a VPN ou desative o kill switch em Configurações ▸ Rede ▸ VPN.', ar: 'هذا البث محظور: شبكة VPN غير متصلة ومفتاح الإيقاف الطارئ مفعّل. اتصل بشبكة VPN، أو أوقف مفتاح الإيقاف الطارئ من الإعدادات ▸ الشبكة ▸ VPN.', he: 'השידור חסום: ה-VPN כבוי ומתג ההשבתה פועל. יש להתחבר ל-VPN או לכבות את מתג ההשבתה בהגדרות ▸ רשת ▸ VPN.' },
    'pl.formatUnsupported': { en: 'This title is in a file format that iPhone cannot play.', es: 'Este título está en un formato de archivo que el iPhone no puede reproducir.', fr: 'Ce titre est dans un format de fichier que l’iPhone ne peut pas lire.', de: 'Dieser Titel hat ein Dateiformat, das das iPhone nicht abspielen kann.', pt: 'Este título está num formato de ficheiro que o iPhone não consegue reproduzir.', ar: 'هذا العنوان بتنسيق ملف لا يمكن لجهاز iPhone تشغيله.', he: 'הכותר הזה בפורמט קובץ שה-iPhone לא יכול לנגן.' },
    'pl.streamFailed': { en: 'The stream could not be played. Try again or choose another title.', es: 'No se pudo reproducir la emisión. Vuelve a intentarlo o elige otro título.', fr: 'Impossible de lire le flux. Réessayez ou choisissez un autre titre.', de: 'Der Stream konnte nicht abgespielt werden. Versuche es noch einmal oder wähle einen anderen Titel.', pt: 'Não foi possível reproduzir a transmissão. Tente de novo ou escolha outro título.', ar: 'تعذّر تشغيل البث. حاول مرة أخرى أو اختر عنوانًا آخر.', he: 'לא ניתן היה לנגן את השידור. אפשר לנסות שוב או לבחור תוכן אחר.' },
    'pl.noSubsTip': { en: 'No subtitles in this title', es: 'Este título no tiene subtítulos', fr: 'Aucun sous-titre pour ce titre', de: 'Keine Untertitel in diesem Titel', pt: 'Este título não tem legendas', ar: 'لا توجد ترجمة لهذا العنوان', he: 'אין כתוביות לתוכן הזה' },
    'pl.noSubsFlash': { en: 'This title has no subtitle tracks', es: 'Este título no tiene pistas de subtítulos', fr: 'Ce titre n’a aucune piste de sous-titres', de: 'Dieser Titel hat keine Untertitelspuren', pt: 'Este título não tem faixas de legenda', ar: 'لا يحتوي هذا العنوان على مسارات ترجمة', he: 'לתוכן הזה אין רצועות כתוביות' },
    'pl.osNeedCreds': { en: 'Enter your OpenSubtitles username and password', es: 'Introduce tu usuario y contraseña de OpenSubtitles', fr: 'Saisissez votre nom d’utilisateur et votre mot de passe OpenSubtitles', de: 'Gib deinen OpenSubtitles-Benutzernamen und dein Passwort ein', pt: 'Digite seu usuário e senha do OpenSubtitles', ar: 'أدخل اسم المستخدم وكلمة المرور في OpenSubtitles', he: 'יש להזין שם משתמש וסיסמה של OpenSubtitles' },
    'pl.osSigningIn': { en: 'Signing in to OpenSubtitles…', es: 'Iniciando sesión en OpenSubtitles…', fr: 'Connexion à OpenSubtitles…', de: 'Anmeldung bei OpenSubtitles …', pt: 'Entrando no OpenSubtitles…', ar: 'جارٍ تسجيل الدخول إلى OpenSubtitles…', he: 'מתחבר ל-OpenSubtitles…' },
    'pl.signInFailed': { en: 'Couldn’t sign in', es: 'No se pudo iniciar sesión', fr: 'Connexion impossible', de: 'Anmeldung fehlgeschlagen', pt: 'Não foi possível entrar', ar: 'تعذّر تسجيل الدخول', he: 'ההתחברות נכשלה' },
    'pl.ok': { en: 'OK', es: 'Aceptar', fr: 'OK', de: 'OK', pt: 'OK', ar: 'حسنًا', he: 'אישור' },
    'pl.osSignedOut': { en: 'Signed out of OpenSubtitles', es: 'Sesión cerrada en OpenSubtitles', fr: 'Déconnecté d’OpenSubtitles', de: 'Von OpenSubtitles abgemeldet', pt: 'Você saiu do OpenSubtitles', ar: 'تم تسجيل الخروج من OpenSubtitles', he: 'התנתקת מ-OpenSubtitles' },
    'pl.menu.enterFs': { en: 'Enter Full Screen', es: 'Pantalla completa', fr: 'Passer en plein écran', de: 'Vollbild', pt: 'Entrar em tela cheia', ar: 'ملء الشاشة', he: 'מסך מלא' },
    'pl.menu.speed': { en: 'Playback Speed ({rate}×)…', es: 'Velocidad de reproducción ({rate}×)…', fr: 'Vitesse de lecture ({rate}×)…', de: 'Wiedergabegeschwindigkeit ({rate}×) …', pt: 'Velocidade de reprodução ({rate}×)…', ar: 'سرعة التشغيل ({rate}×)…', he: 'מהירות ניגון ({rate}×)…' },
    'pl.menu.aspect': { en: 'Aspect Ratio…', es: 'Relación de aspecto…', fr: 'Format d’image…', de: 'Seitenverhältnis …', pt: 'Proporção…', ar: 'نسبة العرض إلى الارتفاع…', he: 'יחס תצוגה…' },
    'pl.menu.subtitles': { en: 'Subtitles…', es: 'Subtítulos…', fr: 'Sous-titres…', de: 'Untertitel …', pt: 'Legendas…', ar: 'الترجمة…', he: 'כתוביות…' },
    'pl.menu.audio': { en: 'Audio Track…', es: 'Pista de audio…', fr: 'Piste audio…', de: 'Tonspur …', pt: 'Faixa de áudio…', ar: 'المسار الصوتي…', he: 'רצועת שמע…' },
    'pl.menu.deint': { en: 'Deinterlace…', es: 'Desentrelazado…', fr: 'Désentrelacement…', de: 'Deinterlacing …', pt: 'Desentrelaçamento…', ar: 'إزالة التشابك…', he: 'ביטול שזירה…' },
    'pl.menu.unlock': { en: 'Unlock Controls', es: 'Desbloquear controles', fr: 'Déverrouiller les commandes', de: 'Steuerung entsperren', pt: 'Desbloquear controles', ar: 'إلغاء قفل عناصر التحكم', he: 'ביטול נעילת פקדים' },
    'pl.menu.lock': { en: 'Lock Controls', es: 'Bloquear controles', fr: 'Verrouiller les commandes', de: 'Steuerung sperren', pt: 'Bloquear controles', ar: 'قفل عناصر التحكم', he: 'נעילת פקדים' },
    'pl.menu.cast': { en: 'AirPlay / Cast…', es: 'AirPlay / Cast…', fr: 'AirPlay / Cast…', de: 'AirPlay / Cast …', pt: 'AirPlay / Cast…', ar: 'AirPlay / Cast…', he: 'AirPlay / Cast…' },
    'pl.menu.info': { en: 'Stream Info', es: 'Información de la emisión', fr: 'Infos du flux', de: 'Stream-Infos', pt: 'Informações da transmissão', ar: 'معلومات البث', he: 'פרטי השידור' },
    'pl.menu.copy': { en: 'Copy Stream URL', es: 'Copiar URL de la emisión', fr: 'Copier l’URL du flux', de: 'Stream-URL kopieren', pt: 'Copiar URL da transmissão', ar: 'نسخ رابط البث', he: 'העתקת כתובת השידור' },
    'pl.menu.keys': { en: 'Keyboard Shortcuts', es: 'Atajos de teclado', fr: 'Raccourcis clavier', de: 'Tastenkürzel', pt: 'Atalhos de teclado', ar: 'اختصارات لوحة المفاتيح', he: 'קיצורי מקלדת' },
    'pl.pipUnavailable': { en: 'Picture in Picture is not available here', es: 'Imagen en imagen no está disponible aquí', fr: 'L’image dans l’image n’est pas disponible ici', de: 'Bild-in-Bild ist hier nicht verfügbar', pt: 'O Picture-in-Picture não está disponível aqui', ar: 'وضع صورة داخل صورة غير متاح هنا', he: 'תמונה בתוך תמונה אינה זמינה כאן' },
    'pl.dolby': { en: 'This channel’s Dolby audio can’t be played on this device: playing it without that sound track.', es: 'El audio Dolby de este canal no se puede reproducir en este dispositivo: se reproduce sin esa pista de sonido.', fr: 'L’audio Dolby de cette chaîne ne peut pas être lu sur cet appareil : lecture sans cette piste son.', de: 'Der Dolby-Ton dieses Senders kann auf diesem Gerät nicht wiedergegeben werden – Wiedergabe ohne diese Tonspur.', pt: 'O áudio Dolby deste canal não pode ser reproduzido neste dispositivo: reproduzindo sem essa faixa de som.', ar: 'لا يمكن تشغيل صوت Dolby لهذه القناة على هذا الجهاز، لذا يُعرض البث دون هذا المسار الصوتي.', he: 'אי אפשר לנגן את שמע ה-Dolby של הערוץ במכשיר הזה: הערוץ מתנגן בלי רצועת השמע הזו.' },
    'pl.subsLoadedLang': { en: 'Subtitles loaded: {lang}', es: 'Subtítulos cargados: {lang}', fr: 'Sous-titres chargés : {lang}', de: 'Untertitel geladen: {lang}', pt: 'Legendas carregadas: {lang}', ar: 'تم تحميل الترجمة: {lang}', he: 'הכתוביות נטענו: {lang}' },
    'pl.err.liveNoSubs': { en: 'Live channels take no subtitle files.', es: 'Los canales en directo no admiten archivos de subtítulos.', fr: 'Les chaînes en direct n’acceptent pas de fichiers de sous-titres.', de: 'Live-Sender unterstützen keine Untertiteldateien.', pt: 'Canais ao vivo não aceitam arquivos de legenda.', ar: 'لا تقبل القنوات المباشرة ملفات الترجمة.', he: 'ערוצים חיים אינם תומכים בקובצי כתוביות.' },
    'pl.err.unknownChannel': { en: 'Unknown channel.', es: 'Canal desconocido.', fr: 'Chaîne inconnue.', de: 'Unbekannter Sender.', pt: 'Canal desconhecido.', ar: 'قناة غير معروفة.', he: 'ערוץ לא ידוע.' },
    'pl.err.noUrl': { en: 'No stream URL available.', es: 'No hay ninguna URL de emisión disponible.', fr: 'Aucune URL de flux disponible.', de: 'Keine Stream-URL verfügbar.', pt: 'Nenhuma URL de transmissão disponível.', ar: 'لا يتوفر رابط للبث.', he: 'אין כתובת שידור זמינה.' },
    'pl.err.clipboard': { en: 'Clipboard unavailable', es: 'Portapapeles no disponible', fr: 'Presse-papiers indisponible', de: 'Zwischenablage nicht verfügbar', pt: 'Área de transferência indisponível', ar: 'الحافظة غير متاحة', he: 'הלוח אינו זמין' },
    'pl.copied': { en: 'Stream URL copied (it contains your playlist credentials)', es: 'URL de la emisión copiada (contiene las credenciales de tu lista)', fr: 'URL du flux copiée (elle contient les identifiants de votre playlist)', de: 'Stream-URL kopiert (sie enthält die Zugangsdaten deiner Playlist)', pt: 'URL da transmissão copiada (ela contém as credenciais da sua playlist)', ar: 'تم نسخ رابط البث (يتضمن بيانات اعتماد قائمة التشغيل)', he: 'כתובת השידור הועתקה (היא כוללת את פרטי ההתחברות של רשימת ההשמעה)' },
    'pl.copyFailed': { en: 'Could not copy: {error}', es: 'No se pudo copiar: {error}', fr: 'Copie impossible : {error}', de: 'Kopieren fehlgeschlagen: {error}', pt: 'Não foi possível copiar: {error}', ar: 'تعذّر النسخ: {error}', he: 'ההעתקה נכשלה: {error}' },
    'pl.err.onlineVod': { en: 'Online subtitles are for movies and series.', es: 'Los subtítulos en línea son para películas y series.', fr: 'Les sous-titres en ligne sont réservés aux films et séries.', de: 'Online-Untertitel gibt es nur für Filme und Serien.', pt: 'As legendas online são para filmes e séries.', ar: 'الترجمات عبر الإنترنت مخصّصة للأفلام والمسلسلات.', he: 'כתוביות מקוונות מיועדות לסרטים ולסדרות.' },
    'pl.err.needKey': { en: 'Add a SubSource or OpenSubtitles API key in Player Settings ▸ Subtitles first.', es: 'Primero añade una clave de API de SubSource u OpenSubtitles en Ajustes del reproductor ▸ Subtítulos.', fr: 'Ajoutez d’abord une clé API SubSource ou OpenSubtitles dans Réglages du lecteur ▸ Sous-titres.', de: 'Füge zuerst unter Player-Einstellungen ▸ Untertitel einen SubSource- oder OpenSubtitles-API-Schlüssel hinzu.', pt: 'Adicione primeiro uma chave de API do SubSource ou do OpenSubtitles em Configurações do player ▸ Legendas.', ar: 'أضف أولًا مفتاح API لـ SubSource أو OpenSubtitles من إعدادات المشغّل ▸ الترجمة.', he: 'יש להוסיף קודם מפתח API של SubSource או OpenSubtitles בהגדרות הנגן ▸ כתוביות.' },
    'pl.err.searchFailed': { en: 'Subtitle search failed.', es: 'La búsqueda de subtítulos ha fallado.', fr: 'La recherche de sous-titres a échoué.', de: 'Die Untertitelsuche ist fehlgeschlagen.', pt: 'A pesquisa de legendas falhou.', ar: 'فشل البحث عن الترجمة.', he: 'חיפוש הכתוביות נכשל.' },
  };

  // ---- engine ------------------------------------------------------------------------------------
  function baseOf(code) { return String(code || '').toLowerCase().split(/[-_]/)[0]; }
  function normalize(code) {
    var base = baseOf(code);
    return SUPPORTED.indexOf(base) >= 0 ? base : null;
  }
  function isRtl(code) { return RTL.indexOf(baseOf(code)) >= 0; }

  /** First supported locale in a navigator.languages-style list, else English. */
  function detect(languages) {
    var list = Array.isArray(languages) ? languages : languages ? [languages] : [];
    for (var i = 0; i < list.length; i++) { var hit = normalize(list[i]); if (hit) return hit; }
    return DEFAULT_LOCALE;
  }

  var pluralRulesCache = Object.create(null);
  function pluralCategory(locale, count) {
    var n = Number(count);
    if (!Number.isFinite(n)) return 'other';
    try {
      if (typeof Intl === 'object' && Intl && typeof Intl.PluralRules === 'function') {
        var rules = pluralRulesCache[locale] || (pluralRulesCache[locale] = new Intl.PluralRules(locale));
        return rules.select(n);
      }
    } catch (e) { /* engine without this locale: English-style fallback below */ }
    return n === 1 ? 'one' : 'other';
  }
  function pickForm(value, locale, vars) {
    if (value == null || typeof value === 'string') return value;
    if (typeof value !== 'object') return String(value);
    var count = vars && vars.count !== undefined ? vars.count : vars && vars.n;
    var cat = pluralCategory(locale, count);
    // Exact zero reads better as its own sentence where a locale defines it (Arabic).
    if (Number(count) === 0 && value.zero) return value.zero;
    return value[cat] !== undefined ? value[cat] : value.other !== undefined ? value.other : value.one;
  }
  function interpolate(text, vars) {
    return String(text).replace(/\{(\w+)\}/g, function (match, name) {
      return vars && vars[name] !== undefined && vars[name] !== null ? String(vars[name]) : match;
    });
  }

  function safeGet(storage) { try { return storage && typeof storage.getItem === 'function' ? storage.getItem(STORAGE_KEY) : null; } catch (e) { return null; } }
  function safeSet(storage, value) {
    try {
      if (!storage) return false;
      if (value) storage.setItem(STORAGE_KEY, value); else storage.removeItem(STORAGE_KEY);
      return true;
    } catch (e) { return false; }
  }

  /**
   * @param {{ storage?: Storage, languages?: string[], strings?: object, warn?: function }} options
   */
  function createI18n(options) {
    var opts = options || {};
    var strings = opts.strings || S;
    var storage = opts.storage || null;
    var warn = typeof opts.warn === 'function' ? opts.warn : function () {};
    var listeners = [];
    var saved = normalize(safeGet(storage));
    var current = saved || detect(opts.languages);

    function lookup(key, locale) {
      var entry = strings[key];
      if (!entry) return undefined;
      if (entry[locale] !== undefined) return { value: entry[locale], locale: locale };
      if (entry[DEFAULT_LOCALE] !== undefined) return { value: entry[DEFAULT_LOCALE], locale: DEFAULT_LOCALE };
      return undefined;
    }
    /** Translate `key`; `fallback` (string or plural map) is the caller's English default. */
    function t(key, vars, fallback) {
      var hit = lookup(key, current);
      var value = hit ? pickForm(hit.value, hit.locale, vars) : pickForm(fallback, DEFAULT_LOCALE, vars);
      if (value == null) { warn('missing string ' + key); return String(key); }
      return interpolate(value, vars);
    }
    function emit() {
      var snapshot = { locale: current, dir: dir() };
      listeners.slice().forEach(function (fn) { try { fn(snapshot); } catch (e) { warn('locale listener failed: ' + (e && e.message)); } });
    }
    /** Pin a locale (persisted), or pass null / 'auto' to follow the device again. */
    function setLocale(code) {
      var auto = code === null || code === undefined || code === '' || code === 'auto';
      var next = auto ? detect(opts.languages) : normalize(code);
      if (!next) throw new Error('Unsupported language: ' + code);
      if (!safeSet(storage, auto ? null : next)) warn('locale not persisted (storage unavailable)');
      saved = auto ? null : next;
      if (next === current) return current;
      current = next;
      emit();
      return current;
    }
    function dir(code) { return isRtl(code === undefined ? current : code) ? 'rtl' : 'ltr'; }
    function onChange(fn) {
      if (typeof fn !== 'function') return function () {};
      listeners.push(fn);
      return function () { listeners = listeners.filter(function (x) { return x !== fn; }); };
    }
    /** Sets lang/dir on a container the shell owns (never on the design's own nodes). */
    function apply(el) {
      if (!el || typeof el.setAttribute !== 'function') return;
      el.setAttribute('lang', current);
      el.setAttribute('dir', dir());
    }
    return Object.freeze({
      t: t, setLocale: setLocale, dir: dir, onChange: onChange, apply: apply,
      locale: function () { return current; },
      isAuto: function () { return !saved; },
      has: function (key) { return !!strings[key]; },
      languages: function () { return LANGUAGES; },
    });
  }

  // ---- app wiring --------------------------------------------------------------------------------
  function install() {
    if (!ROOT || ROOT.__relayI18n || typeof ROOT.document === 'undefined') return;
    var storage = null;
    try { storage = ROOT.localStorage || null; } catch (e) { storage = null; }
    var nav = ROOT.navigator || {};
    var languages = nav.languages && nav.languages.length ? Array.prototype.slice.call(nav.languages) : nav.language ? [nav.language] : [];
    ROOT.__relayI18n = createI18n({ storage: storage, languages: languages, warn: function (m) { if (ROOT.console) ROOT.console.warn('[relay-i18n] ' + m); } });
  }
  // Installed immediately (not on DOMContentLoaded): onboarding.js and player-ui.js read it as they load.
  install();

  return {
    createI18n: createI18n, detect: detect, isRtl: isRtl, interpolate: interpolate, pluralCategory: pluralCategory,
    STRINGS: S, SUPPORTED: SUPPORTED, LANGUAGES: LANGUAGES, RTL: RTL, STORAGE_KEY: STORAGE_KEY,
  };
});

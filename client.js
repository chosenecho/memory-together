window.__ModuleLoader__.load({ id:"dsh-memory-together", factory(require) {
 const {createElement:h,useEffect,useRef,useState}=require("react")
 const {Switch,SegmentedTabs,Input,Button,MarkdownText,Modal,RiskConfirmation,Toast}=require("@deepseek-ai/dsh-client-ui-primitives/client")

 const SETTINGS_ENDPOINT='/memory-together/settings'
 const SETTINGS_HEADERS={'X-Memory-Together-Settings':'1','Content-Type':'application/json'}
 const ICONS={
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  home:'M3 10l9-7 9 7v10h-6v-7H9v7H3Z',
  people:'M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M3 21v-2a7 6 0 0 1 14 0v2M17 4a4 4 0 0 1 0 8m2 3q3 1 3 6',
  person:'M17 7a5 5 0 1 1-10 0 5 5 0 0 1 10 0M4 21a8 7 0 0 1 16 0',
  clock:'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l3 2',
  book:'M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5q-5-2-10 1v15',
  heart:'M12 21 4 13C-3 5 7-1 12 6c5-7 15-1 8 7Z',
  compass:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M16 8l-2 6-6 2 2-6Z',
  folder:'M2 7V4h7l3 3h10v13H2Z M2 10h20',
  star:'M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3Z',
  close:'M6 6l12 12M6 18L18 6',
  right:'M9 5l7 7-7 7',
  left:'M15 5l-7 7 7 7',
  file:'M5 2h9l5 5v15H5ZM9 12h6m-6 4h4',
  trash:'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7',
 }
 const labels={
  language:['zh','en',"ja","es","fr","de","ru","pt"],
  title:["一起记忆","Memory Together","一緒に記憶","Recordemos juntos","Souvenons-nous ensemble","Gemeinsam erinnern","Помним вместе","Vamos lembrar juntos"],
  toggle:["长期记忆","Long-term memory","長期記憶","Memoria a largo plazo","Mémoire à long terme","Langzeitgedächtnis","Долговременная память","Memória de longo prazo"],
  on:["让 AI 记住你的偏好和经历，在新对话中继续使用。","Let AI remember your preferences and experiences across conversations.","会話をまたいで好みや経験を AI に覚えてもらいます。","Permite que la IA recuerde tus preferencias y experiencias entre conversaciones.","Permettre à l’IA de retenir vos préférences et expériences d’une conversation à l’autre.","Die KI kann sich über mehrere Chats hinweg deine Vorlieben und Erfahrungen merken.","ИИ сможет помнить ваши предпочтения и опыт в разных чатах.","Permita que a IA lembre suas preferências e experiências entre conversas."],
  off:["已有记忆和快照会保留，正在进行的操作可能继续。","Existing memories and snapshots are kept. Operations in progress may continue.","既存の記憶とスナップショットは保持されます。進行中の操作は続く場合があります。","Se conservan los recuerdos y las instantáneas. Las operaciones en curso pueden continuar.","Les souvenirs et instantanés existants sont conservés. Les opérations en cours peuvent se poursuivre.","Erinnerungen und Sicherungen bleiben erhalten. Laufende Vorgänge können fortgesetzt werden.","Существующие записи и снимки сохранятся. Начатые операции могут продолжиться.","As memórias e os instantâneos existentes serão mantidos. As operações em andamento podem continuar."],
  unknown:["暂时无法读取长期记忆状态。","Could not read the memory setting.","記憶の設定を読み取れませんでした。","No se pudo leer la configuración de memoria.","Impossible de lire les paramètres de mémoire.","Die Einstellung für das Gedächtnis konnte nicht gelesen werden.","Не удалось прочитать настройки памяти.","Não foi possível ler a configuração da memória."],
  saveFailed:["未能保存更改。","Could not save changes.","変更を保存できませんでした。","No se pudieron guardar los cambios.","Impossible d’enregistrer les modifications.","Änderungen konnten nicht gespeichert werden.","Не удалось сохранить изменения.","Não foi possível salvar as alterações."],
  saving:["正在保存…","Saving…","保存中…","Guardando…","Enregistrement…","Speichern…","Сохранение…","Salvando…"],
  current:["当前记忆","Memories","記憶","Recuerdos","Souvenirs","Erinnerungen","Записи","Memórias"],
  history:["历史快照","Snapshots","スナップショット","Instantáneas","Instantanés","Sicherungen","Снимки","Instantâneos"],
  search:["搜索记忆","Search memories","記憶を検索","Buscar recuerdos","Rechercher des souvenirs","Erinnerungen suchen","Поиск по памяти","Pesquisar memórias"],
  reset:["清空搜索","Clear search","検索をクリア","Borrar búsqueda","Effacer la recherche","Suche löschen","Очистить поиск","Limpar pesquisa"],
  results:["搜索结果","Search results","検索結果","Resultados de búsqueda","Résultats de recherche","Suchergebnisse","Результаты поиска","Resultados da pesquisa"],
  one:["找到 1 条结果","1 result","1 件","1 resultado","1 résultat","1 Treffer","1 результат","1 resultado"],
  count:["找到 {count} 条结果","{count} results","{count} 件","{count} resultados","{count} résultats","{count} Treffer","Найдено: {count}","{count} resultados"],
  partial:["部分记忆未能搜索","Some memories could not be searched","一部の記憶を検索できませんでした","No se pudo buscar en algunos recuerdos","Impossible de rechercher dans certains souvenirs","Einige Erinnerungen konnten nicht durchsucht werden","Поиск выполнен не по всем записям","Não foi possível pesquisar em algumas memórias"],
  none:["没有找到相关记忆","No matching memories","一致する記憶はありません","No hay recuerdos coincidentes","Aucun souvenir correspondant","Keine passenden Erinnerungen","Подходящих записей нет","Nenhuma memória encontrada"],
  more:["加载更多","Load more","さらに読み込む","Cargar más","Afficher la suite","Mehr laden","Показать ещё","Carregar mais"],
  empty:["暂无记忆","No memories yet","まだ記憶がありません","Aún no hay recuerdos","Aucun souvenir pour le moment","Noch keine Erinnerungen","Записей пока нет","Ainda não há memórias"],
  missing:["文件缺失","File missing","ファイルがありません","Falta el archivo","Fichier manquant","Datei fehlt","Файл отсутствует","Arquivo ausente"],
  unreadable:["暂时无法读取","Unable to read this file","このファイルを読み取れません","No se puede leer este archivo","Impossible de lire ce fichier","Datei kann nicht gelesen werden","Не удалось прочитать файл","Não foi possível ler este arquivo"],
  emptyTopic:["这个主题还没有记忆","No memories in this topic yet","このトピックにはまだ記憶がありません","Este tema aún no tiene recuerdos","Aucun souvenir dans ce thème pour le moment","Noch keine Erinnerungen zu diesem Thema","В этой теме пока нет записей","Ainda não há memórias neste tópico"],
  emptyNote:["这份笔记还没有内容","This note is empty","このノートは空です","Esta nota está vacía","Cette note est vide","Diese Notiz ist leer","Заметка пуста","Esta nota está vazia"],
  related:["关联笔记","Related notes","関連ノート","Notas relacionadas","Notes associées","Verwandte Notizen","Связанные заметки","Notas relacionadas"],
  help:["如何更正这份记忆？","How do I correct a memory?","記憶を修正するには？","¿Cómo corrijo un recuerdo?","Comment corriger un souvenir ?","Wie korrigiere ich eine Erinnerung?","Как исправить запись?","Como corrigir uma memória?"],
  answer:["直接在对话里告诉 AI 哪些内容需要修改或忘记。","Tell AI in a conversation what to change or forget.","修正または忘れてほしい内容を会話で AI に伝えてください。","Dile a la IA en una conversación qué debe cambiar u olvidar.","Dans une conversation, dites à l’IA ce qu’elle doit changer ou oublier.","Sag der KI im Chat, was sie ändern oder vergessen soll.","Скажите ИИ в чате, что нужно изменить или забыть.","Diga à IA em uma conversa o que deve mudar ou esquecer."],
  body:["记忆正文，只读","Memory content, read only","記憶の内容（読み取り専用）","Contenido del recuerdo, solo lectura","Contenu du souvenir en lecture seule","Inhalt der Erinnerung, schreibgeschützt","Содержимое записи, только чтение","Conteúdo da memória, somente leitura"],
  back:["返回{source}","Back to {source}","{source}に戻る","Volver a {source}","Retour à {source}","Zurück zu {source}","Назад — {source}","Voltar para {source}"],
  loading:["正在读取…","Loading…","読み込み中…","Cargando…","Chargement…","Laden…","Загрузка…","Carregando…"],
  retry:["重试","Retry","再試行","Reintentar","Réessayer","Erneut versuchen","Повторить","Tentar novamente"],
  today:["今天","Today","今日","Hoy","Aujourd’hui","Heute","Сегодня","Hoje"],
  yesterday:["昨天","Yesterday","昨日","Ayer","Hier","Gestern","Вчера","Ontem"],
  earliest:["最早保留的快照","Earliest retained snapshot","保存されている最も古いスナップショット","Instantánea conservada más antigua","Plus ancien instantané conservé","Älteste vorhandene Sicherung","Самый ранний из сохранённых снимков","Instantâneo mais antigo disponível"],
  unchanged:["没有变化","No changes","変更なし","Sin cambios","Aucune modification","Keine Änderungen","Без изменений","Sem alterações"],
  changes:["{names}等 {count} 项","{count} changes including {names}","{names}など {count} 件の変更","{count} cambios, entre ellos {names}","{count} modifications, dont {names}","{count} Änderungen, darunter {names}","Изменений: {count}, включая {names}","{count} alterações, incluindo {names}"],
  noHistory:["暂无历史快照","No snapshots yet","まだスナップショットがありません","Aún no hay instantáneas","Aucun instantané pour le moment","Noch keine Sicherungen","Снимков пока нет","Ainda não há instantâneos"],
  snapshot:["快照","Snapshot","スナップショット","Instantánea","Instantané","Sicherung","Снимок","Instantâneo"],
  openSnapshot:["查看快照 {time}，{changes}","View snapshot at {time}, {changes}","{time} のスナップショットを表示、{changes}","Ver instantánea de {time}, {changes}","Afficher l’instantané de {time}, {changes}","Sicherung von {time} anzeigen, {changes}","Показать снимок за {time}, {changes}","Ver instantâneo de {time}, {changes}"],
  detail:["快照详情","Snapshot details","スナップショットの詳細","Detalles de la instantánea","Détails de l’instantané","Details zur Sicherung","Сведения о снимке","Detalhes do instantâneo"],
  emptySnapshot:["这份快照中没有相关内容","No content for this memory in this snapshot","このスナップショットにはこの記憶の内容がありません","No hay contenido para este recuerdo en la instantánea","Ce souvenir est vide dans cet instantané","Diese Erinnerung ist in der Sicherung leer","В этом снимке запись пуста","Esta memória está vazia neste instantâneo"],
  restoreFile:["恢复这份记忆","Restore this memory","この記憶を復元","Restaurar este recuerdo","Restaurer ce souvenir","Diese Erinnerung wiederherstellen","Восстановить запись","Restaurar esta memória"],
  restoreAll:["恢复全部记忆","Restore all memories","すべての記憶を復元","Restaurar todos los recuerdos","Restaurer tous les souvenirs","Alle Erinnerungen wiederherstellen","Восстановить все записи","Restaurar todas as memórias"],
  fileTitle:["恢复这份记忆？","Restore this memory?","この記憶を復元しますか？","¿Restaurar este recuerdo?","Restaurer ce souvenir ?","Diese Erinnerung wiederherstellen?","Восстановить эту запись?","Restaurar esta memória?"],
  allTitle:["恢复全部记忆？","Restore all memories?","すべての記憶を復元しますか？","¿Restaurar todos los recuerdos?","Restaurer tous les souvenirs ?","Alle Erinnerungen wiederherstellen?","Восстановить все записи?","Restaurar todas as memórias?"],
  allFiles:["全部主题和笔记","All topics and notes","すべてのトピックとノート","Todos los temas y notas","Tous les thèmes et notes","Alle Themen und Notizen","Все темы и заметки","Todos os tópicos e notas"],
  fileImpact:["用快照替换这份记忆，其他记忆不变。","Replace this memory with the snapshot. Other memories will stay the same.","この記憶をスナップショットの内容で置き換えます。他の記憶は変わりません。","Se sustituirá este recuerdo por el de la instantánea. Los demás no cambiarán.","Ce souvenir sera remplacé par celui de l’instantané. Les autres resteront inchangés.","Diese Erinnerung wird durch die gesicherte Version ersetzt. Alle anderen bleiben unverändert.","Запись будет заменена версией из снимка. Другие записи не изменятся.","Esta memória será substituída pela versão do instantâneo. As demais não mudarão."],
  emptyImpact:["这份快照中的主题为空。恢复后将清除这个主题的当前正文，其他文件不变。","This topic is empty in the snapshot. Restoring it will clear its current content. Other files will stay the same.","スナップショット内のこのトピックは空です。復元すると現在の内容が消去されます。他のファイルは変わりません。","Este tema está vacío en la instantánea. Si lo restauras, se borrará su contenido actual. Los demás archivos no cambiarán.","Ce thème est vide dans l’instantané. Le restaurer effacera son contenu actuel. Les autres fichiers resteront inchangés.","Dieses Thema ist in der Sicherung leer. Die Wiederherstellung löscht den aktuellen Inhalt. Andere Dateien bleiben unverändert.","Тема в снимке пуста. Восстановление удалит её текущее содержимое. Другие файлы не изменятся.","Este tópico está vazio no instantâneo. Restaurá-lo apagará o conteúdo atual. Os demais arquivos não mudarão."],
  allImpact:["所有记忆将回到这个时间点。之后新增的记忆会从当前库移除。","All memories will return to this point in time. Memories added later will be removed from your current library.","すべての記憶をこの時点に戻します。それ以降に追加した記憶は現在のライブラリから削除されます。","Todos los recuerdos volverán a este momento. Los añadidos después se eliminarán de la biblioteca actual.","Tous les souvenirs reviendront à cet état. Les souvenirs ajoutés depuis seront retirés de la bibliothèque actuelle.","Alle Erinnerungen werden auf diesen Stand zurückgesetzt. Später hinzugefügte Erinnerungen werden aus der aktuellen Sammlung entfernt.","Все записи вернутся к состоянию на этот момент. Более поздние записи будут удалены из текущей библиотеки.","Todas as memórias voltarão a esse momento. As adicionadas depois serão removidas da biblioteca atual."],
  fileConfirm:["恢复","Restore","復元","Restaurar","Restaurer","Wiederherstellen","Восстановить","Restaurar"],
  allConfirm:["全部恢复","Restore all","すべて復元","Restaurar todo","Tout restaurer","Alle wiederherstellen","Восстановить всё","Restaurar tudo"],
  restored:["已恢复『{name}』","Restored “{name}”","「{name}」を復元しました","Se restauró «{name}»","« {name} » restauré","„{name}“ wiederhergestellt","Восстановлено: «{name}»","“{name}” restaurada"],
  allDone:["已恢复全部记忆","All memories restored","すべての記憶を復元しました","Se restauraron todos los recuerdos","Tous les souvenirs ont été restaurés","Alle Erinnerungen wiederhergestellt","Все записи восстановлены","Todas as memórias foram restauradas"],
  clear:["清空全部记忆","Clear all memories","すべての記憶を消去","Borrar todos los recuerdos","Effacer tous les souvenirs","Alle Erinnerungen löschen","Очистить всю память","Apagar todas as memórias"],
  clearTitle:["清空全部记忆？","Clear all memories?","すべての記憶を消去しますか？","¿Borrar todos los recuerdos?","Effacer tous les souvenirs ?","Alle Erinnerungen löschen?","Очистить всю память?","Apagar todas as memórias?"],
  clearImpact:["将永久删除全部记忆和历史快照，长期记忆开关保持不变。","All memories and snapshots will be permanently deleted. Your long-term memory setting will stay the same.","すべての記憶とスナップショットを完全に削除します。長期記憶の設定は変わりません。","Se eliminarán para siempre todos los recuerdos e instantáneas. La configuración de memoria a largo plazo no cambiará.","Tous les souvenirs et instantanés seront définitivement supprimés. Le réglage de la mémoire à long terme restera inchangé.","Alle Erinnerungen und Sicherungen werden dauerhaft gelöscht. Die Einstellung für das Langzeitgedächtnis bleibt unverändert.","Все записи и снимки будут удалены навсегда. Настройка долговременной памяти не изменится.","Todas as memórias e todos os instantâneos serão excluídos permanentemente. A configuração da memória de longo prazo não mudará."],
  ack:["我了解此操作无法撤销","I understand this cannot be undone","この操作を取り消せないことを理解しました","Entiendo que esta acción no se puede deshacer","Je comprends que cette action est irréversible","Mir ist klar, dass sich dies nicht rückgängig machen lässt","Я понимаю, что это действие нельзя отменить","Entendo que esta ação não pode ser desfeita"],
  delete:["永久清空","Delete permanently","完全に削除","Eliminar definitivamente","Supprimer définitivement","Endgültig löschen","Удалить навсегда","Excluir permanentemente"],
  cleared:["已清空全部记忆","All memories cleared","すべての記憶を消去しました","Se borraron todos los recuerdos","Tous les souvenirs ont été effacés","Alle Erinnerungen gelöscht","Память очищена","Todas as memórias foram apagadas"],
  cancel:["取消","Cancel","キャンセル","Cancelar","Annuler","Abbrechen","Отмена","Cancelar"],
  close:["关闭","Close","閉じる","Cerrar","Fermer","Schließen","Закрыть","Fechar"],
  copy:["复制代码","Copy code","コードをコピー","Copiar código","Copier le code","Code kopieren","Скопировать код","Copiar código"],
  copied:["已复制","Copied","コピーしました","Copiado","Copié","Kopiert","Скопировано","Copiado"],
  footnotes:["脚注","Footnotes","脚注","Notas al pie","Notes de bas de page","Fußnoten","Сноски","Notas de rodapé"],
  image:["（图片）","(Image)","（画像）","(Imagen)","(Image)","(Bild)","(Изображение)","(Imagem)"],
  material:["生活条件","Living conditions","生活環境","Condiciones de vida","Conditions de vie","Lebensumstände","Условия жизни","Condições de vida"],
  relations:["社会关系","Relationships","人間関係","Relaciones","Relations","Beziehungen","Отношения","Relacionamentos"],
  identity:["身份与处境","Identity and social context","アイデンティティと社会的背景","Identidad y contexto social","Identité et contexte social","Identität und soziales Umfeld","Личность и окружение","Identidade e contexto social"],
  historyTopic:["个人经历","Personal history","生い立ちと経歴","Historia personal","Parcours personnel","Lebensgeschichte","Личная история","História pessoal"],
  ability:["知识与能力","Knowledge and skills","知識とスキル","Conocimientos y habilidades","Connaissances et compétences","Wissen und Fähigkeiten","Знания и навыки","Conhecimentos e habilidades"],
  interests:["兴趣与愿望","Interests and aspirations","興味と目標","Intereses y aspiraciones","Intérêts et aspirations","Interessen und Ziele","Интересы и стремления","Interesses e aspirações"],
  values:["价值观与信念","Values and beliefs","価値観と信念","Valores y creencias","Valeurs et convictions","Werte und Überzeugungen","Ценности и убеждения","Valores e crenças"],
  activities:["活动与作品","Activities and work","活動と仕事","Actividades y trabajo","Activités et travail","Aktivitäten und Arbeit","Занятия и работа","Atividades e trabalho"],
  possibilities:["未来的可能性","Future possibilities","将来の可能性","Posibilidades futuras","Perspectives d’avenir","Zukunftsperspektiven","Возможности в будущем","Possibilidades futuras"],
  busy:["有会话正在写入记忆，请稍后重试。","A conversation is writing to memory. Try again later.","会話で記憶を書き込み中です。後でもう一度お試しください。","Una conversación está guardando recuerdos. Inténtalo más tarde.","Une conversation enregistre des souvenirs. Réessayez plus tard.","Ein Chat speichert gerade Erinnerungen. Versuche es später erneut.","В чате идёт запись в память. Повторите позже.","Uma conversa está gravando memórias. Tente mais tarde."],
  capture_failed:["未能保存当前快照，记忆未更改。","Could not save a snapshot of the current library. Your memories have not changed.","現在のライブラリのスナップショットを保存できませんでした。記憶は変わっていません。","No se pudo guardar una instantánea de la biblioteca actual. Tus recuerdos no han cambiado.","Impossible d’enregistrer un instantané de la bibliothèque actuelle. Vos souvenirs sont intacts.","Die aktuelle Sammlung konnte nicht gesichert werden. Deine Erinnerungen sind unverändert.","Не удалось создать снимок текущей библиотеки. Записи не изменились.","Não foi possível salvar um instantâneo da biblioteca atual. Suas memórias não mudaram."],
  restore_failed:["恢复没有完成，请稍后重试。","Could not restore memories. Try again later.","記憶を復元できませんでした。後でもう一度お試しください。","No se pudieron restaurar los recuerdos. Inténtalo más tarde.","Impossible de restaurer les souvenirs. Réessayez plus tard.","Wiederherstellen fehlgeschlagen. Versuche es später erneut.","Не удалось восстановить записи. Повторите позже.","Não foi possível restaurar as memórias. Tente mais tarde."],
  clear_failed:["清空没有完成，请稍后重试。","Could not clear memories. Try again later.","記憶を消去できませんでした。後でもう一度お試しください。","No se pudieron borrar los recuerdos. Inténtalo más tarde.","Impossible d’effacer les souvenirs. Réessayez plus tard.","Löschen fehlgeschlagen. Versuche es später erneut.","Не удалось очистить память. Повторите позже.","Não foi possível apagar as memórias. Tente mais tarde."],
  invalid_query:["请换一个关键词再试。","Try another search term.","別の検索語をお試しください。","Prueba con otro término.","Essayez un autre terme.","Versuche einen anderen Suchbegriff.","Попробуйте другой запрос.","Tente outro termo."],
  invalid_cursor:["搜索结果已变化，请重试。","Search results have changed. Try again.","検索結果が変わりました。もう一度お試しください。","Los resultados cambiaron. Vuelve a intentarlo.","Les résultats ont changé. Réessayez.","Die Ergebnisse haben sich geändert. Versuche es erneut.","Результаты изменились. Повторите поиск.","Os resultados mudaram. Tente de novo."],
  snapshot_not_found:["找不到这份快照或文件。","Snapshot or file not found.","スナップショットまたはファイルが見つかりません。","No se encontró la instantánea o el archivo.","Instantané ou fichier introuvable.","Sicherung oder Datei nicht gefunden.","Снимок или файл не найден.","Instantâneo ou arquivo não encontrado."],
  snapshot_corrupt:["部分快照数据已损坏，无法读取或恢复。","Damaged snapshot data cannot be read or restored.","破損したスナップショットは読み取りも復元もできません。","No se pueden leer ni restaurar instantáneas dañadas.","Impossible de lire ou de restaurer un instantané endommagé.","Beschädigte Sicherungen können weder gelesen noch wiederhergestellt werden.","Повреждённый снимок нельзя прочитать или восстановить.","Não é possível ler nem restaurar um instantâneo danificado."],
  not_found:["找不到这份记忆。","Memory not found.","記憶が見つかりません。","No se encontró el recuerdo.","Souvenir introuvable.","Erinnerung nicht gefunden.","Запись не найдена.","Memória não encontrada."],
  network:["无法连接服务，请检查连接后重试。","Check your connection and try again.","接続を確認してもう一度お試しください。","Comprueba tu conexión y vuelve a intentarlo.","Vérifiez votre connexion et réessayez.","Prüfe die Verbindung und versuche es erneut.","Проверьте подключение и повторите попытку.","Verifique sua conexão e tente de novo."],
  forbidden:["没有权限，请刷新页面后重试。","Access denied. Refresh the page and try again.","アクセスが拒否されました。ページを再読み込みしてもう一度お試しください。","Acceso denegado. Actualiza la página y vuelve a intentarlo.","Accès refusé. Actualisez la page et réessayez.","Zugriff verweigert. Lade die Seite neu und versuche es erneut.","Доступ запрещён. Обновите страницу и повторите попытку.","Acesso negado. Atualize a página e tente de novo."],
  unauthorized:["登录已失效，请重新登录。","Your session expired. Sign in again.","セッションの有効期限が切れました。再度ログインしてください。","La sesión caducó. Vuelve a iniciar sesión.","Votre session a expiré. Reconnectez-vous.","Deine Sitzung ist abgelaufen. Melde dich erneut an.","Срок сеанса истёк. Войдите снова.","A sessão expirou. Entre novamente."],
  conflict:["目标位置已有同名内容。","An item with this name already exists.","同じ名前の項目が既にあります。","Ya existe un elemento con ese nombre.","Un élément porte déjà ce nom.","Ein Eintrag mit diesem Namen ist bereits vorhanden.","Элемент с таким именем уже существует.","Já existe um item com esse nome."],
  invalid_path:["无法读取该文件。","Cannot read this file.","このファイルを読み取れません。","No se puede leer este archivo.","Impossible de lire ce fichier.","Diese Datei kann nicht gelesen werden.","Не удалось прочитать этот файл.","Não é possível ler este arquivo."],
  protected_path:["该文件受保护。","This file is protected.","このファイルは保護されています。","Este archivo está protegido.","Ce fichier est protégé.","Diese Datei ist geschützt.","Файл защищён.","Este arquivo está protegido."],
  too_large:["请求内容过大。","The request is too large.","リクエストが大きすぎます。","La solicitud es demasiado grande.","La requête est trop volumineuse.","Die Anfrage ist zu groß.","Слишком большой запрос.","A solicitação é muito grande."],
  file_too_long:["文件过大，无法完整显示。","This file is too large to display.","ファイルが大きすぎて表示できません。","El archivo es demasiado grande para mostrarlo.","Ce fichier est trop volumineux pour être affiché.","Die Datei ist zu groß für die Anzeige.","Файл слишком велик для просмотра.","O arquivo é muito grande para exibição."],
  total_too_long:["记忆总容量已超出上限。","Memory storage is full.","記憶の保存容量がいっぱいです。","El almacenamiento de recuerdos está lleno.","L’espace de stockage des souvenirs est plein.","Der Speicher für Erinnerungen ist voll.","Хранилище памяти заполнено.","O armazenamento de memórias está cheio."],
  index_too_long:["记忆索引过长。","The memory index is too long.","記憶の索引が長すぎます。","El índice de recuerdos es demasiado largo.","L’index des souvenirs est trop long.","Der Erinnerungsindex ist zu lang.","Индекс памяти слишком длинный.","O índice de memórias é muito longo."],
  request_failed:["操作没有完成，请稍后重试。","The operation failed. Try again later.","操作に失敗しました。後でもう一度お試しください。","La operación falló. Inténtalo más tarde.","L’opération a échoué. Réessayez plus tard.","Vorgang fehlgeschlagen. Versuche es später erneut.","Ошибка операции. Повторите позже.","Falha na operação. Tente mais tarde."],
 }
 const dictionaries=Object.fromEntries(['zh','en','ja','es','fr','de','ru','pt'].map((lang,i)=>[lang,
  Object.fromEntries(Object.entries(labels).map(([key,pair])=>[key,pair[i]]))]))
 const NS='memory-together'
 const topics={material:'home',relations:'people',identity:'person',history:'clock',ability:'book',interests:'heart',values:'compass',activities:'folder',possibilities:'star'}
 function topic(path) {
  const key=path.slice(0,-3)
  return path.endsWith('.md')&&Object.hasOwn(topics,key)?key:null
 }
 function titleFor(file,t) {
  const key=topic(file.path)
  if(key&&!file.customTitle) return t(key==='history'?'historyTopic':key)
  return file.name||basename(file.path)
 }
 function errorText(error,t) {
  return t(Object.hasOwn(labels,error?.code)?error.code:'request_failed')
 }
 function summarizeSnapshotChanges(current,previous,t,locale) {
  if(!previous) return t('earliest')
  const changed=snapshotChangePaths(current,previous)
  if(!changed.length) return t('unchanged')
  const names=new Intl.ListFormat(locale,{type:'unit'}).format(changed.slice(0,2).map(path=>titleFor({path},t)))
  return changed.length<=2?names:t('changes',{names,count:changed.length.toLocaleString(locale)})
 }
 function formatLocalDate(ms,t,locale) {
  const yesterday=new Date()
  yesterday.setDate(yesterday.getDate()-1)
  const key=formatLocalDateKey(ms)
  if(key===formatLocalDateKey(Date.now())) return t('today')
  if(key===formatLocalDateKey(yesterday)) return t('yesterday')
  return new Date(ms).toLocaleDateString(locale,{dateStyle:'long'})
 }
 function failure(code) {
  const normalized=typeof code==='string'&&code?code:'request_failed'
  const error=Error(normalized)
  error.code=normalized
  return error
 }

 function statusErrorCode(status) {
  if(status===401||status===403) return 'forbidden'
  if(status===404) return 'not_found'
  if(status===409) return 'conflict'
  if(status===413) return 'too_large'
  if(status>=500) return 'internal'
  return 'invalid_request'
 }

 async function api(action, fields) {
  let response
  try {
   response=await fetch(SETTINGS_ENDPOINT,{
    method:'POST',
    headers:SETTINGS_HEADERS,
    body:JSON.stringify(Object.assign({action:action},fields||{}))
   })
  } catch (cause) {
   throw failure('network')
  }
  let payload=null
  try { payload=await response.json() } catch (cause) { payload=null }
  if(!response.ok) {
   throw failure(payload&&typeof payload.error==='string'?payload.error:statusErrorCode(response.status))
  }
  if(!payload||typeof payload!=='object'||Array.isArray(payload)) throw failure('bad_response')
  if(payload.ok===false) throw failure(typeof payload.error==='string'?payload.error:'request_failed')
  return payload
 }

 function switchMemory(turnOn) {
  return turnOn?api('on'):api('off')
 }

 async function readFile(path) {
  const result=await api('file-read',{path:path,presentation:true})
  const file=result&&result.file
  if(!file||typeof file!=='object') throw failure('not_found')
  if(file.ok===false) throw failure(typeof file.error==='string'?file.error:'request_failed')
  if(typeof file.content!=='string') throw failure('bad_response')
  return file
 }

 async function listSnapshots() {
  const result=await api('snapshot-list')
  if(!result||!Array.isArray(result.items)) throw failure('bad_response')
  return {items:result.items,error:result.partial?failure('snapshot_corrupt'):null}
 }

 async function readSnapshotFile(id,path) {
  const result=await api('snapshot-read',{id:id,path:path,presentation:true})
  if(!result||typeof result!=='object'||typeof result.content!=='string') throw failure('bad_response')
  return {
   id:typeof result.id==='string'?result.id:id,
   path:typeof result.path==='string'?result.path:path,
   content:result.content,
   view:result.view
  }
 }

 function restoreSnapshot(id,filePath) {
  const fields={id:id}
  if(typeof filePath==='string'&&filePath) fields.path=filePath
  return api('snapshot-restore',fields)
 }

 function pad2(value) {
  return value<10?'0'+value:''+value
 }

 function formatLocalDateKey(ms) {
  const date=new Date(ms)
  return date.getFullYear()+'-'+pad2(date.getMonth()+1)+'-'+pad2(date.getDate())
 }

 function basename(path) {
  const value=typeof path==='string'?path:''
  const parts=value.split('/')
  return parts[parts.length-1]||value
 }

 function snapshotChangePaths(current,previous) {
  const currentFiles=current&&Array.isArray(current.files)?current.files:[]
  const previousFiles=previous&&Array.isArray(previous.files)?previous.files:[]
  const previousMap={}
  const currentMap={}
  for(let index=0;index<previousFiles.length;index+=1) {
   const item=previousFiles[index]
   if(item&&typeof item.path==='string') previousMap[item.path]=item.sha256
  }
  for(let index=0;index<currentFiles.length;index+=1) {
   const item=currentFiles[index]
   if(item&&typeof item.path==='string') currentMap[item.path]=item.sha256
  }
  const changed=[]
  for(let index=0;index<currentFiles.length;index+=1) {
   const item=currentFiles[index]
   if(!item||typeof item.path!=='string') continue
   if(previousMap[item.path]!==item.sha256) changed.push(item.path)
  }
  for(let index=0;index<previousFiles.length;index+=1) {
   const item=previousFiles[index]
   if(!item||typeof item.path!=='string') continue
   if(!Object.prototype.hasOwnProperty.call(currentMap,item.path)) changed.push(item.path)
  }
  return changed
 }

 function groupSnapshots(items,t,locale) {
  const valid=[]
  const source=Array.isArray(items)?items:[]
  for(let index=0;index<source.length;index+=1) {
   const item=source[index]
   if(!item||typeof item!=='object'||typeof item.id!=='string'||typeof item.createdAt!=='number'||!isFinite(item.createdAt)) continue
   valid.push(item)
  }
  valid.sort((left,right)=>{
   if(left.createdAt!==right.createdAt) return left.createdAt-right.createdAt
   return left.id<right.id?-1:left.id>right.id?1:0
  })
  const summaries={}
  for(let index=0;index<valid.length;index+=1) {
   summaries[valid[index].id]=summarizeSnapshotChanges(valid[index],index>0?valid[index-1]:null,t,locale)
  }
  const groups=[]
  for(let index=valid.length-1;index>=0;index-=1) {
   const item=valid[index]
   const key=formatLocalDateKey(item.createdAt)
   const last=groups.length?groups[groups.length-1]:null
   const row={item:item,summary:summaries[item.id]}
   if(last&&last.key===key) last.items.push(row)
   else groups.push({key:key,label:formatLocalDate(item.createdAt,t,locale),items:[row]})
  }
  return groups
 }

 function safeDecode(value) {
  try { return decodeURIComponent(value) } catch (cause) { return value }
 }

 function resolveLinkedPath(currentPath,target) {
  let raw=String(target||'').trim()
  if(!raw) return null
  if(raw.charAt(0)==='<') {
   raw=raw.slice(1)
   if(raw.charAt(raw.length-1)==='>') raw=raw.slice(0,-1)
  }
  const cut=raw.search(/[?#]/)
  if(cut!==-1) raw=raw.slice(0,cut)
  if(!raw||raw.indexOf('\\')!==-1) return null
  raw=safeDecode(raw)
  if(!raw||raw.indexOf('\\')!==-1||/[\u0000-\u001f\u007f]/.test(raw)) return null
  if(raw.charAt(0)==='/'||/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return null
  const base=String(currentPath||'').split('/')
  base.pop()
  const parts=raw.split('/')
  for(let index=0;index<parts.length;index+=1) {
   const part=parts[index]
   if(!part||part==='.') continue
   if(part==='..') {
    if(!base.length) return null
    base.pop()
    continue
   }
   if(part.charAt(0)==='.') return null
   base.push(part)
  }
  if(!base.length) return null
  const resolved=base.join('/')
  if(resolved.length>320||!/\.md$/i.test(resolved)) return null
  if(resolved===String(currentPath||'')) return null
  return resolved
 }

 function extractLinks(content,currentPath) {
  const links=[]
  const seen={}
  const text=String(content||'')
  const pattern=/\[([^\]\n]{1,160})\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g
  let match
  while((match=pattern.exec(text))!==null) {
   const resolved=resolveLinkedPath(currentPath,match[2])
   if(!resolved||seen[resolved]) continue
   seen[resolved]=true
   const label=String(match[1]||'').trim().slice(0,120)
   links.push({path:resolved,label:label||resolved})
  }
  return links
 }

 function replaceImageSyntax(segment,t) {
  return segment
   .replace(/!\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g,(whole,alt)=>alt||t('image'))
   .replace(/!\[([^\]\n]*)\]\[([^\]\n]*)\]/g,(whole,alt)=>alt||t('image'))
   .replace(/!\[([^\]\n]*)\]/g,(whole,alt)=>alt||t('image'))
   .replace(/!\[/g,'!\\[')
 }

 function neutralizeMarkdownImages(text,t) {
  const source=typeof text==='string'?text:''
  const lines=source.split('\n')
  const out=[]
  let fence=null
  for(let index=0;index<lines.length;index+=1) {
   const line=lines[index]
   const fenceMatch=/^\s{0,3}(`{3,}|~{3,})/.exec(line)
   if(fenceMatch) {
    const marker=fenceMatch[1].charAt(0)
    const length=fenceMatch[1].length
    if(!fence) fence={marker:marker,len:length}
    else if(fence.marker===marker&&length>=fence.len) fence=null
    out.push(line)
    continue
   }
   if(fence) {
    out.push(line)
    continue
   }
   let result=''
   let cursor=0
   while(cursor<line.length) {
    if(line.charAt(cursor)==='`') {
     let run=1
     while(line.charAt(cursor+run)==='`') run+=1
     const ticks=line.slice(cursor,cursor+run)
     const close=line.indexOf(ticks,cursor+run)
     if(close!==-1) {
      result+=line.slice(cursor,close+run)
      cursor=close+run
      continue
     }
     result+=ticks
     cursor+=run
     continue
    }
    let next=cursor
    while(next<line.length&&line.charAt(next)!=='`') next+=1
    result+=replaceImageSyntax(line.slice(cursor,next),t)
    cursor=next
   }
   out.push(result)
  }
  return out.join('\n')
 }

 function prepareDocument(raw,meta,fallbackName,path,t) {
  const fields=meta?.view||meta||{}
  return {
   title:fields.name||fallbackName||path,
   description:fields.description||'',
   body:neutralizeMarkdownImages(meta?.view?.body??raw,t)
  }
 }

 function highlightText(text,query) {
  const source=typeof text==='string'?text:''
  const raw=typeof query==='string'?query.trim():''
  if(!raw||!source) return source
  const terms=[]
  const candidates=[raw].concat(raw.split(/\s+/))
  for(let index=0;index<candidates.length;index+=1) {
   const term=candidates[index].trim()
   if(term&&terms.indexOf(term)===-1) terms.push(term)
  }
  if(!terms.length) return source
  terms.sort((left,right)=>right.length-left.length)
  const lowerTerms=terms.map(term=>term.toLowerCase())
  const lowerSource=source.toLowerCase()
  const parts=[]
  let cursor=0
  let index=0
  let markIndex=0
  while(index<source.length) {
   let length=0
   for(let termIndex=0;termIndex<lowerTerms.length;termIndex+=1) {
    if(lowerTerms[termIndex]&&lowerSource.startsWith(lowerTerms[termIndex],index)) {
     length=lowerTerms[termIndex].length
     break
    }
   }
   if(length>0) {
    if(index>cursor) parts.push(source.slice(cursor,index))
    markIndex+=1
    parts.push(h('mark',{key:'mt-hl-'+markIndex,className:'mt-highlight'},source.slice(index,index+length)))
    index+=length
    cursor=index
   } else {
    index+=1
   }
  }
  if(!parts.length) return source
  if(cursor<source.length) parts.push(source.slice(cursor))
  return h('span',{className:'mt-highlight-wrap'},parts)
 }

 function findFocusTarget(root,key) {
  if(!root||typeof key!=='string'||!key) return null
  const nodes=root.querySelectorAll('[data-focus-key]')
  for(let index=0;index<nodes.length;index+=1) {
   const node=nodes[index]
   if(node.getAttribute('data-focus-key')!==key) continue
   if(node.disabled) continue
   if(typeof node.closest==='function'&&node.closest('[hidden]')) continue
   return node
  }
  return null
 }

 function Icon({name,size=18}) {
  return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':'true','focusable':'false'},h('path',{d:ICONS[name]||ICONS.book}))
 }

 const css=`
.mt-root{container-type:inline-size;width:100%;min-width:0;padding:8px 0;color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.55;overflow-wrap:anywhere;--mt-muted:color-mix(in srgb,var(--dsw-alias-label-secondary) 75%,var(--dsw-alias-label-primary))}
.mt-root *{box-sizing:border-box}
.mt-root :where(h2,h3,p){margin:0}
.mt-root :is(button,summary,[tabindex]):focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
.mt-root button{white-space:normal;height:auto;max-width:100%;overflow-wrap:anywhere}
.mt-root svg{flex:none}
.mt-root .mt-title{font-size:18px;font-weight:500;line-height:28px;margin-bottom:16px}
.mt-card{border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl,14px);background:var(--dsw-alias-settings-card-fill)}
.mt-toggle,.mt-toolbar,.mt-heading,.mt-actions,.mt-alert{display:flex;align-items:center;gap:12px;justify-content:space-between}
.mt-toggle{padding:13px 16px;margin-bottom:10px}
.mt-toggle>div:first-child{flex:1;min-width:0}
.mt-muted,.mt-root small,.mt-root .mt-clear,.mt-root .mt-back,.mt-root summary{color:var(--mt-muted);font-size:13px;font-weight:400}
.mt-toolbar{position:sticky;top:0;z-index:2;background:var(--dsw-alias-bg-layer-2);padding:6px 0 11px}
.mt-toolbar .mt-tabs{flex:0 0 53%;min-width:0}
.mt-toolbar [role=tab]{flex:1;min-width:0;min-height:30px;padding-inline:5px;font-size:13px}
.mt-search{position:relative;flex:1;min-width:0}
.mt-search .mt-input{width:100%;min-width:0}
.mt-search input{min-width:0;padding-right:32px}
.mt-search .mt-reset{position:absolute;right:3px;top:50%;transform:translateY(-50%);width:28px;height:28px;padding:0}
.mt-root .mt-row{display:flex;width:100%;min-height:53px;border-radius:10px;align-items:center;gap:14px;padding:13px 16px;text-align:left;line-height:1.5;position:relative;font-size:14px;scroll-margin-block:6px;color:inherit}
.mt-root .mt-row>svg{color:var(--mt-muted)}
.mt-entry+.mt-entry>.mt-row:before{content:'';position:absolute;inset:0 16px auto 48px;border-top:.5px solid var(--dsw-alias-border-l2)}
.mt-copy{flex:1;min-width:0}
.mt-root strong{font-weight:550}
.mt-copy>*{display:block}
.mt-copy small{margin-top:3px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.mt-root .mt-trail{font-size:12px;margin:0 0 2px}
.mt-root .mt-clear{margin-top:16px;padding:8px}
.mt-root .mt-clear:is(:hover,:focus-visible):enabled,.mt-alert{color:var(--dsw-alias-state-error-primary)}
.mt-heading,.mt-actions,.mt-alert{flex-wrap:wrap;gap:8px}
.mt-alert{font-size:13px;justify-content:flex-start}
.mt-root .mt-heading{margin:0 0 14px}
.mt-root .mt-back{margin:0 0 14px;padding:5px 8px}
.mt-root .mt-group{font-size:13px;font-weight:500;margin:14px 0 8px}
.mt-root .mt-status{margin:6px 0 12px;font-size:13px;font-weight:400}
.mt-root .mt-version,.mt-facts{padding:10px 12px;margin:0 0 18px;background:var(--dsw-alias-interactive-bg-hover);border-radius:10px;overflow-wrap:anywhere}
.mt-root .mt-article{user-select:text;line-height:1.8}
.mt-article h2{font-size:20px;line-height:1.5}
.mt-root .mt-description{margin:7px 0 15px;font-size:14px}
.mt-prose{min-width:0;max-width:100%;overflow:auto;margin-block:12px}
.mt-root details{margin-top:20px}
.mt-root summary{cursor:pointer;padding-block:6px}
.mt-root .mt-action,.mt-actions button{padding:7px 14px;min-height:34px;height:auto;white-space:normal}
.mt-root .mt-highlight,.mt-root ::highlight(memory-hit){color:inherit;background-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 24%,transparent)}
.mt-dialog{max-height:calc(100dvh - 40px);overflow:hidden}
.mt-dialog-body{overflow:auto;min-height:0;overflow-wrap:anywhere}
.mt-actions{justify-content:flex-end}
.mt-risk>div:last-child{flex-wrap:wrap}
.mt-risk>div:last-child button{height:auto;white-space:normal;min-height:36px}
@container (max-width:470px){
 .mt-toolbar{flex-direction:column;align-items:stretch;gap:8px}
 .mt-toolbar .mt-tabs,.mt-search{flex:auto;width:100%}
 .mt-root .mt-row,.mt-toggle{gap:10px;padding:12px}
 .mt-row+.mt-row:before{left:40px}
}
@media(prefers-reduced-motion:reduce){.mt-root *{transition:none!important;animation:none!important}}
`
 // Find the host settings scroller. Nested scroll surfaces can strand the
 // focused detail above or below the visible part of a small settings window.
 function scrollHost(root) {
  for(let el=root.parentElement;el;el=el.parentElement) {
   if(/auto|scroll/.test(getComputedStyle(el).overflowY)) return el
  }
  return document.scrollingElement
 }

 function reveal(root,target,position) {
  const host=scrollHost(root)
  if(position!=null) host.scrollTop=position
  target.focus({preventScroll:true})
  const rect=target.getBoundingClientRect(), frame=host.getBoundingClientRect()
  const bar=root.querySelector('.mt-toolbar')
  const top=bar&&!bar.contains(target)?Math.max(frame.top,bar.getBoundingClientRect().bottom):frame.top
  if(rect.top<top||rect.height>frame.bottom-top) host.scrollTop+=rect.top-top-4
  else if(rect.bottom>frame.bottom) host.scrollTop+=rect.bottom-frame.bottom+4
 }

 // Highlight rendered Markdown via ranges so selection and copying remain intact.
 function markBody(node,query) {
  if(!node||!query||!window.CSS?.highlights||!window.Highlight) return
  const hits=new Highlight()
  const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT)
  const pattern=new RegExp(query.split(/\s+/).map(term=>term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|'),'giu')
  for(let text=walker.nextNode();text;text=walker.nextNode()) {
   for(const match of text.data.matchAll(pattern)) {
    const range=new Range()
    range.setStart(text,match.index)
    range.setEnd(text,match.index+match[0].length)
    hits.add(range)
   }
  }
  CSS.highlights.set('memory-hit',hits)
  return ()=>CSS.highlights.delete('memory-hit')
 }

 function Page({t}) {
  const locale=t('language')
  const root=useRef(null),prose=useRef(null),lock=useRef(false)
  const scroll=useRef({current:0,history:0}),focus=useRef(null)
  const enter=useRef(null),composing=useRef(false),request=useRef(0),library=useRef(0),opening=useRef(0)
  const switchRevision=useRef(0)
  const [space,setSpace]=useState(null),[history,setHistory]=useState(null)
  const [tab,setTab]=useState('current'),[stack,setStack]=useState([])
  const [input,setInput]=useState(''),[query,setQuery]=useState('')
  const [search,setSearch]=useState(null),[retry,setRetry]=useState(0)
  const [busy,setBusy]=useState(''),[toggleError,setToggleError]=useState(null)
  const [pending,setPending]=useState(null),[failed,setFailed]=useState(null)
  const [dialog,setDialog]=useState(null),[ack,setAck]=useState(false)
  const [problem,setProblem]=useState(null),[toast,setToast]=useState(null)
  const [versions,setVersions]=useState({})
  const current=tab==='current',detail=stack.at(-1),snapshot=detail?.snapshot
  const memory=space?.memory,roots=memory?.roots||[],notes=memory?.notes||[]
  const files=snapshot?snapshot.files.map(f=>({...f,...versions[f.path]})):[...roots,...notes]
  const byPath=new Map(files.map(file=>[file.path,file]))
  const name=file=>titleFor(file,t)
  const time=ms=>new Date(ms).toLocaleString(locale,{dateStyle:'long',timeStyle:'medium'})
  const counts=new Map()
  for(const file of files)counts.set(name(file),(counts.get(name(file))||0)+1)
  const caption=file=>counts.get(name(file))>1?file.path:''
  const group=file=>new Intl.ListFormat(locale,{type:'unit'}).format((file.owners||[]).map(path=>byPath.get(path)).filter(Boolean).map(name))
  const matches=search?.query===query?search:null
  const clear=dialog?.kind==='clear',single=dialog?.kind==='file'
  const empty=roots.length===9&&!memory.partial&&!files.some(file=>file.issue||file.hasContent||file.description)
   &&!history?.error&&history?.items?.length===0

  function reload() {
   const id=++library.current,revision=switchRevision.current
   // A toggle supersedes only the switch value of an overlapping library read.
   const currentSwitch=()=>revision===switchRevision.current&&lock.current!=='toggle'
   api('space',{presentation:true}).then(value=>{
    if(id!==library.current)return
    if(currentSwitch()){
     if(value.stateError)setToggleError(null)
     setSpace(value)
    } else if(value.memory)setSpace(previous=>({...previous,memory:value.memory}))
   }).catch(error=>{
    if(id!==library.current||!currentSwitch())return
    setToggleError(null)
    setSpace(previous=>previous?.memory||previous?.stateError
     ?{...previous,stateError:true}
     :{error})
   })
   listSnapshots().then(value=>{if(id===library.current)setHistory(value)})
    .catch(error=>{if(id===library.current)setHistory({items:[],error})})
  }
  useEffect(()=>{
   reload()
   return ()=>{library.current++;opening.current++;request.current++}
  },[])

  useEffect(()=>{
   if(!root.current)return
   const target=focus.current
   if(!target)return
   focus.current=null
   const node=findFocusTarget(root.current,target.key)||root.current.querySelector('[aria-selected=true]')||root.current.querySelector('.mt-back')
   if(node)reveal(root.current,node,target.top)
  })
  useEffect(()=>markBody(prose.current,current?query:''),[detail,query,locale,current])

  // Only read title metadata for the selected snapshot, never reuse today's
  // headings. Limit concurrent reads and discard bodies after extracting links.
  useEffect(()=>{
   setVersions({})
   if(!snapshot)return
   let live=true,index=0
   const rows={}
   async function worker(){
    while(live&&index<snapshot.files.length) {
     const {path}=snapshot.files[index++]
     try {
      const {view}=await readSnapshotFile(snapshot.id,path)
      rows[path]={name:view.name,customTitle:view.customTitle,links:extractLinks([view.description,view.body].join('\n'),path)}
     } catch { rows[path]={issue:'unreadable'} }
    }
   }
   Promise.all(Array.from({length:4},worker)).then(()=>{
    if(!live)return
    for(const path of Object.keys(rows).filter(topic)){
     const queue=new Set([path,...Object.keys(rows).filter(p=>p.startsWith(path.slice(0,-3)+'/'))])
     for(const key of queue){
      const row=rows[key]
      if(!row)continue
      if(!topic(key))(row.owners??=[]).push(path)
      for(const link of row.links||[])queue.add(link.path)
     }
    }
    setVersions(rows)
   })
   return ()=>{live=false}
  },[snapshot])

  function update(value) {
   setInput(value)
   if(composing.current)return
   if(value.trim()!==query) {
    enter.current=null
    opening.current++
    setPending(null)
    request.current++
    setQuery(value.trim())
    setSearch(null)
    setFailed(null)
   }
  }
  async function lookup(cursor) {
   const id=++request.current
   const previous=cursor?matches.results:[]
   setSearch({query,results:previous,loading:true})
   try {
    const result=await api('search',{query,cursor})
    if(request.current!==id)return
    if(!Array.isArray(result.results))throw failure('bad_response')
    setSearch({query,results:[...previous,...result.results],nextCursor:result.nextCursor,partial:result.partial})
   } catch(error) {
    if(request.current===id)setSearch({query,results:previous,error})
   }
  }
  useEffect(()=>{
   if(!query)return
   const timer=setTimeout(()=>lookup(),130)
   return ()=>{clearTimeout(timer);request.current++}
  },[query,retry])

  useEffect(()=>{
   if(enter.current!==query||!matches||matches.loading)return
   enter.current=null
   if(current&&!detail&&document.activeElement===findFocusTarget(root.current,'input'))
    root.current.querySelector('[data-result]')?.click()
  },[matches,query,current,detail])

  async function toggleMemory(next) {
   if(lock.current||!space)return
   lock.current='toggle'
   setBusy('toggle')
   setToggleError(null)
   try {
    const result=await switchMemory(next)
    setSpace(previous=>({...previous,enabled:result.enabled??next,stateError:false}))
   } catch {
    const actual=await api('space',{presentation:true}).catch(()=>null)
    if(actual?.stateError||typeof actual?.enabled!=='boolean'){
     setSpace(previous=>({...previous,...actual,stateError:true}))
    } else {
     setSpace(actual)
     if(actual.enabled!==next)setToggleError({next})
    }
   } finally {
    switchRevision.current++
    lock.current=false
    setBusy('')
   }
  }

  function savePosition() {return root.current?scrollHost(root.current).scrollTop:0}
  function resetSearch() {
   composing.current=false
   focus.current={key:'input',top:0}
   update('')
  }
  function switchTab(next) {
   if(next===tab)return
   enter.current=null
   scroll.current[tab]=savePosition()
   opening.current++
   setPending(null)
   setFailed(null)
   setTab(next)
   focus.current={key:'tab',top:scroll.current[next]}
   reload()
  }
  function push(item,key) {
   const top=savePosition()
   setStack(old=>[...old,{...item,from:key,top}])
   focus.current={key:'back',top:0}
  }
  function back() {
   opening.current++
   setPending(null)
   setFailed(null)
   focus.current={key:detail.from,top:detail.top}
   setStack(stack.slice(0,-1))
   if(stack.length===1)reload()
  }
  async function openFile(path,key,version=snapshot) {
   const id=++opening.current
   setPending(key)
   setFailed(null)
   try {
    const file=version?await readSnapshotFile(version.id,path):await readFile(path)
    if(id===opening.current)push({snapshot:version,file},key)
   } catch(error) {
    if(id===opening.current){
     setFailed({key,error,path})
     focus.current={key}
    }
   } finally {if(id===opening.current)setPending(null)}
  }
  function searchKeys(event) {
   if(dialog||detail||!current||composing.current||event.isComposing||event.keyCode===229)return
   const field=event.target===findFocusTarget(root.current,'input')
   const rows=[...root.current.querySelectorAll('[data-result]')]
   const index=rows.indexOf(event.target)
   if(!field&&index<0)return
   if(field&&event.key==='Enter') {
    event.preventDefault()
    if(rows.length)rows[0].click()
    else if(query&&(!matches||matches.loading))enter.current=query
   } else if(['ArrowDown','ArrowUp'].includes(event.key)&&rows.length) {
    event.preventDefault()
    const next=index+(event.key==='ArrowDown'?1:-1)
    reveal(root.current,next<0?findFocusTarget(root.current,'input'):rows[Math.min(next,rows.length-1)])
   }
  }
  useEffect(()=>{
   if(!root.current||dialog)return
   function escape(event) {
    if(event.key!=='Escape'||!root.current?.contains(event.target))return
    if(composing.current||event.isComposing||event.keyCode===229){event.stopPropagation();return}
    if(!detail&&!(current&&input))return
    event.preventDefault()
    event.stopPropagation()
    if(detail)back()
    else resetSearch()
   }
   window.addEventListener('keydown',escape,true)
   return ()=>window.removeEventListener('keydown',escape,true)
  })

  function ask(kind,file,blank) {
   opening.current++
   setPending(null)
   setAck(false)
   setProblem(null)
   setDialog({kind,file,blank,snapshot})
  }
  useEffect(()=>{
   if(!dialog||!root.current)return
   // RiskConfirmation marks its checkbox as autofocus. Its footer owns
   // cancel first, then the irreversible action, regardless of language.
   const frame=requestAnimationFrame(()=>{
    const modal=document.activeElement.closest('[role=dialog]')
    if(!modal||!modal.querySelector('[data-modal-autofocus]'))return
    if(clear)modal.classList.add('mt-risk')
    modal.lastElementChild?.querySelector('button')?.focus()
   })
   return ()=>cancelAnimationFrame(frame)
  },[dialog])
  function cancel() {
   if(lock.current)return
   setDialog(null)
   setProblem(null)
   setAck(false)
  }
  async function confirm() {
   if(lock.current||!dialog||(clear&&!ack))return
   lock.current=true
   setBusy(dialog.kind)
   setProblem(null)
   try {
    if(clear)await api('clear')
    else await restoreSnapshot(dialog.snapshot.id,dialog.file?.path)
    opening.current++
    request.current++
    setDialog(null)
    setAck(false)
    setFailed(null)
    setToggleError(null)
    setTab('current')
    setStack([])
    setInput('')
    setQuery('')
    setSearch(null)
    setVersions({})
    setSpace(null)
    setHistory(null)
    scroll.current={current:0,history:0}
    focus.current={key:'tab',top:0}
    reload()
    setToast({key:clear?'cleared':single?'restored':'allDone',file:dialog.file})
    if(single)await openFile(dialog.file.path,'restored',null)
   } catch(error) {setProblem(error)}
   finally {lock.current=false;setBusy('')}
  }
  function alert(text,action) {
   return h('div',{className:'mt-alert',role:'alert'},text,
    action&&h(Button,{size:'sm',onClick:action},t('retry')))
  }
  function row({key,icon,title,subtitle,trail,onClick,result,label}) {
   return h('div',{key,className:'mt-entry'},
    h(Button,{className:'mt-row','data-focus-key':key,'data-result':result?'':undefined,
     'aria-label':label,'aria-busy':pending===key,onClick},
     h(Icon,{name:icon}),
     h('span',{className:'mt-copy'},
      trail&&h('small',{className:'mt-trail'},trail),
      h('strong',null,result?highlightText(title,query):title),
      subtitle&&h('small',null,result?highlightText(subtitle,query):subtitle)),
     pending===key?h('small',null,t('loading')):h(Icon,{name:'right',size:15})),
    failed?.key===key&&alert(errorText(failed.error,t),onClick))
  }
  function fileRow(file,result=false) {
   const key='row:'+file.path
   const info=byPath.get(file.path)||file
   const title=name(info)
   const icon=topics[topic(file.path)]||'file'
   const hint=caption(info)
   if(!snapshot&&!result&&file.issue)return h('div',{key,className:'mt-entry'},
    h('div',{className:'mt-row'},h(Icon,{name:icon}),h('div',{className:'mt-copy'},h('strong',null,title),
     alert(t(file.issue==='missing'?'missing':'unreadable'),reload),
     h(Button,{size:'sm',onClick:()=>switchTab('history')},t('history')))))
   return row({key,icon,title,result,trail:hint||group(info),
    subtitle:result?(file.snippet===title||!info.customTitle&&topic(file.path)&&file.snippet===file.name?'':file.snippet):snapshot?(info.issue?t('unreadable'):null):file.description||(!file.hasContent?t('empty'):null),
    onClick:()=>openFile(file.path,key)})
  }
  const card=children=>h('div',{className:'mt-card'},children)
  const status=text=>h('p',{className:'mt-status mt-muted',role:'status'},text)
  function searchResults() {
   const results=[...(matches?.results||[])]
   // Built-in labels are translated only in settings. Include a match on
   // the label that the user actually sees without changing model retrieval.
   if(matches&&!matches.loading&&!matches.error)for(const file of roots) {
    if(!file.issue&&!file.customTitle&&name(file).toLowerCase().includes(query.toLowerCase())
      &&!results.some(item=>item.path===file.path))results.push(file)
   }
   return h('section',{'aria-label':t('results')},
    h('h3',{className:'mt-status mt-muted','aria-live':'polite'},
     !matches||matches.loading?t('loading'):matches.error?t('results'):t(results.length===1?'one':'count',{count:results.length.toLocaleString(locale)})),
    matches?.error&&alert(errorText(matches.error,t),()=>setRetry(n=>n+1)),
    matches?.partial&&alert(t('partial'),()=>{reload();setRetry(n=>n+1)}),
    results.length?card(results.map(file=>fileRow(file,true))):matches&&!matches.loading&&!matches.partial&&!matches.error&&
     h('div',null,status(t('none')),h(Button,{onClick:resetSearch},t('reset'))),
    matches?.nextCursor&&h(Button,{onClick:()=>lookup(matches.nextCursor)},t('more')))
  }
  function historyList() {
   if(!history)return status(t('loading'))
   return h('div',null,
    history.error&&alert(errorText(history.error,t),reload),
    !history.error&&!history.items.length&&status(t('noHistory')),
    groupSnapshots(history.items,t,locale).map(day=>h('section',{key:day.key},
     h('h3',{className:'mt-group'},day.label),
     card(day.items.map(({item,summary})=>{
      const key='snapshot:'+item.id
      return row({key,icon:'clock',title:new Date(item.createdAt).toLocaleTimeString(locale),
       label:t('openSnapshot',{time:time(item.createdAt),changes:summary}),subtitle:summary,
       onClick:()=>push({snapshot:item},key)})
     })))))
  }
  function list() {
   const known=typeof space?.enabled==='boolean'&&!space.stateError
   return h('div',null,
    h('h2',{className:'mt-title'},t('title')),
    h('div',{className:'mt-toggle mt-card'},
     h('div',null,h('strong',null,t('toggle')),
      toggleError?alert(t('saveFailed'),()=>toggleMemory(toggleError.next)):
       !known&&space?alert(t('unknown'),reload):
       h('div',{className:'mt-muted',id:'mt-description',role:'status'},t(!space?'loading':busy==='toggle'?'saving':space.enabled?'on':'off'))),
     known&&h(Switch,{checked:space.enabled,label:t('toggle'),disabled:!!busy,
      describedBy:toggleError?undefined:'mt-description',onChange:toggleMemory})),
    h('div',{className:'mt-toolbar'},
     h(SegmentedTabs,{className:'mt-tabs',label:t('title'),value:tab,onChange:switchTab,
      items:['current','history'].map(value=>({value,label:t(value),id:'mt-tab-'+value,panelId:'mt-panel-'+value}))}),
     current&&h('div',{className:'mt-search'},
      h(Input,{className:'mt-input',value:input,placeholder:t('search'),'aria-label':t('search'),
       'data-focus-key':'input',maxLength:200,autoComplete:'off',enterKeyHint:'search',
       icon:h(Icon,{name:'search',size:16}),
       onCompositionStart:()=>{composing.current=true},
       onCompositionEnd:e=>{composing.current=false;update(e.target.value)},
       onChange:e=>update(e.target.value)}),
      input&&h(Button,{className:'mt-reset','aria-label':t('reset'),onClick:resetSearch},h(Icon,{name:'close',size:15})))),
    h('div',{role:'tabpanel',id:'mt-panel-'+tab,'aria-labelledby':'mt-tab-'+tab},
     !current?historyList():query?searchResults():!space?status(t('loading')):
     memory?card(roots.map(file=>fileRow(file))):space.error?null:alert(t('unreadable'),reload)),
    (!current||!input)&&h(Button,{className:'mt-clear',disabled:!!busy||empty,onClick:()=>ask('clear'),
     icon:h(Icon,{name:'trash',size:16})},t('clear')))
  }

  function documentInfo(file) {
   const fields=file.view||file
   return {...fields,path:file.path}
  }
  function article(file) {
   const info=documentInfo(file),path=file.path
   const doc=prepareDocument(file.content,file,name(info),path,t)
   const hit=text=>highlightText(text,current?query:'')
   const links=extractLinks([doc.description,doc.body].join('\n'),path).filter(link=>!snapshot||byPath.has(link.path))
   if(topic(path))for(const note of files) {
    if(note.path.startsWith(path.slice(0,-3)+'/')&&!links.some(link=>link.path===note.path))
     links.push({path:note.path,label:name(note)})
   }
   const blank=!doc.body.trim()&&!doc.description
   const emptyFile=blank&&!links.length&&(snapshot||byPath.has(path)&&!byPath.get(path).hasContent)
   const trail=caption(info)||group(byPath.get(path)||{})
   const markdownLabels={code:{copyLabel:t('copy'),copiedLabel:t('copied')},footnotes:t('footnotes')}
   return h('article',{className:'mt-article',key:path},
    snapshot&&h('div',{className:'mt-version mt-muted',role:'note','aria-label':t('snapshot')},t('snapshot'),' · ',time(snapshot.createdAt)),
    trail&&h('div',{className:'mt-muted'},trail),
    h('h2',null,hit(name(info))),
    doc.description&&h('p',{className:'mt-description mt-muted'},hit(doc.description)),
    doc.body.trim()&&h('div',{ref:prose,className:'mt-prose',tabIndex:0,role:'region','aria-label':t('body')},
     h(MarkdownText,{text:doc.body,labels:markdownLabels,omitHtml:true,textInteractionSource:true})),
    emptyFile&&status(t(snapshot?'emptySnapshot':topic(path)?'emptyTopic':'emptyNote')),
    links.length>0&&h('section',null,h('h3',{className:'mt-group'},t('related')),
     card(links.map(link=>{
      const key='link:'+link.path
      return row({key,title:link.label,icon:'file',onClick:()=>openFile(link.path,key)})
     }))),
    snapshot?h(Button,{className:'mt-action',variant:'outline',disabled:!!busy,
     onClick:()=>ask('file',info,blank&&!!topic(path))},t('restoreFile')):
     !emptyFile&&h('details',null,h('summary',null,t('help')),h('p',null,t('answer'))))
  }
  function reader() {
   const previous=stack.at(-2)
   const source=previous?.file?name(documentInfo(previous.file)):t(previous?'detail':current&&query?'results':tab)
   return h('div',null,
    h(Button,{className:'mt-back','aria-label':t('back',{source}),'data-focus-key':'back',onClick:back,
     icon:h(Icon,{name:'left',size:16})},source),
    detail.file?article(detail.file):h('section',null,
     h('div',{className:'mt-heading'},h('h2',{className:'mt-title'},t('detail')),
      h(Button,{className:'mt-action',variant:'outline',disabled:!!busy,onClick:()=>ask('all')},t('restoreAll'))),
     status(time(snapshot.createdAt)),files.length?card(files.map(file=>fileRow(file))):status(t('emptySnapshot'))))
  }

  return h('section',{ref:root,className:'mt-root','aria-label':t('title'),onKeyDown:searchKeys},
   h('style',null,css),detail?reader():list(),
   failed?.key==='restored'&&alert(errorText(failed.error,t),()=>openFile(failed.path,'restored',null)),
   h(RiskConfirmation,{open:clear,title:t('clearTitle'),
    description:[t('clearImpact'),problem&&errorText(problem,t)].filter(Boolean).join(' '),
    cancelLabel:t('cancel'),closeLabel:t('close'),confirmLabel:t(problem?'retry':'delete'),
    acknowledgeLabel:t('ack'),acknowledged:ack,disabled:!!busy,
    onAcknowledgedChange:setAck,onCancel:cancel,onConfirm:confirm}),
   h(Modal,{open:!!dialog&&!clear,onClose:cancel,title:t(single?'fileTitle':'allTitle'),
    className:'mt-dialog',contentClassName:'mt-dialog-body',tone:'warning',closeLabel:t('close'),
    footer:h('div',{className:'mt-actions'},
     h(Button,{variant:'outline','data-modal-autofocus':true,onClick:cancel,disabled:!!busy},t('cancel')),
     h(Button,{variant:'primary',onClick:confirm,disabled:!!busy},t(busy?'saving':problem?'retry':single?'fileConfirm':'allConfirm')))},
    dialog&&!clear&&h('div',null,
     h('div',{className:'mt-facts'},h('strong',null,single?name(dialog.file):t('allFiles')),
      single&&caption(dialog.file)&&h('div',null,caption(dialog.file)),h('div',null,time(dialog.snapshot.createdAt))),
     t(single?dialog.blank?'emptyImpact':'fileImpact':'allImpact'),
     problem&&alert(errorText(problem,t)))),
   toast&&h(Toast,{text:t(toast.key,toast.file?{name:name(toast.file)}:{}),tone:'success',onDone:()=>setToast(null)}))
 }

 return {inject:['slots','locale'],apply(ctx){
  ctx.effect(()=>ctx.locale.register(NS,dictionaries))
  const t=ctx.locale.bind(NS)
  return ctx.effect(()=>ctx.slots.inject('settings.section',()=>ctx.slots.register({
   name:'settings.section',id:NS,locale:NS,order:15,label:()=>t('title')
  },Page)))
 }}
}})
